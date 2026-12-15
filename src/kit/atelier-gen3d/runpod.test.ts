import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { runpodEngine } from './runpod.js';
import { fixtureGlb } from '../../ux-sim/sim-world/desktop/atelier-engine-runpod.js';
import policy from '../../../graphs/policies/runpod-mcp-gpu.yaml';
import pack from '../../../graphs/policies/booth-studio-gen3d.yaml';

test('seat downloads only authenticated files on its own relay and does not log credentials', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atelier-runpod-test-'));
  try {
    const relay = 'https://relay.example.test';
    const secret = 'test-seat-secret';
    const seatsPath = join(root, 'seats.json');
    await writeFile(seatsPath, JSON.stringify({ pending: [], seats: [{
      relay, token: secret, grant: 'fixture', seat: 'fixture', jobs: ['image-to-3d'],
      until: '2027-01-01T00:00:00Z', redeemedAt: '2026-12-14T00:00:00Z', from: 'Fixture',
    }] }));
    for (const link of [relay + '/v1/grant/files/run_1', 'https://other.example.test/v1/grant/files/run_1',
      relay + '/run_1', relay + '/v1/grant/files/run_1?token=' + secret]) {
      const legitimate = link === relay + '/v1/grant/files/run_1';
      const calls: string[] = [];
      const logs: unknown[] = [];
      const fileName = legitimate ? 'valid.glb' : 'rejected.glb';
      const engine = runpodEngine({ policy, seatsPath, now: () => new Date('2026-12-14T00:00:00Z'),
        outPath: () => join(root, fileName), record: e => logs.push(e), onEvent: e => logs.push(e),
        fetch: Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
          const req = new Request(url, init);
          expect(req.headers.get('authorization')).toBe(`Bearer ${secret}`);
          expect(req.redirect).toBe('error');
          calls.push(req.url);
          if (new URL(req.url).pathname === '/v1/grant/run') return Response.json({ ok: true, output: { modelUrl: link }, cost: '$0.04' });
          return new Response(new Uint8Array(fixtureGlb()));
        }, { preconnect: () => {} }),
      });
      const result = await engine.generate(Buffer.from('photo'), { refHeightM: 1 }, { signal: new AbortController().signal });
      expect(result.ok).toBe(legitimate);
      const stageCalls = legitimate ? [relay + '/v1/grant/run', link] : [relay + '/v1/grant/run'];
      expect(calls).toEqual([...stageCalls, ...stageCalls]);
      expect(await readdir(root)).not.toContain('rejected.glb');
      expect(JSON.stringify({ logs, result })).not.toContain(secret);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('own key uses the commercial endpoint and generates TripoSR then TRELLIS without exposing the key', async () => {
  const root = await mkdtemp(join(tmpdir(), 'atelier-byok-test-'));
  try {
    const secret = 'synthetic-own-key';
    const approval = { line: 'fixture', endpoint: 'fixture', workerImage: `fixture:${pack.runpod.commercial_worker_tag}`,
      maxSeconds: 60, startupSeconds: 60, maxMicros: 100_000, microsPerSecond: 100 }; // Source: synthetic approval fits the conversion budget
    const logs: unknown[] = [];
    const stages: string[] = [];
    const models: string[] = [];
    const engine = runpodEngine({ policy, approval, seatsPath: join(root, 'seats.json'), ownSecretRef: policy.secretRef,
      readSecret: async () => secret, outPath: stage => join(root, `${stage}.glb`),
      record: e => logs.push(e), onEvent: e => logs.push(e),
      fetch: Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
        const addr = new URL(String(url));
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${secret}`);
        if (addr.origin === new URL(policy.mcpUrl).origin) {
          const request = JSON.parse(String(init?.body));
          if (request.method.startsWith('notifications/')) return new Response(null, { status: 202 });
          const remote = { id: approval.endpoint, type: 'QUEUE', flashboot: 'OFF', image: approval.workerImage,
            workers: { min: 0, max: 1, idleTimeout: policy.idleSeconds, initTimeout: approval.startupSeconds },
            gpu: { pools: [policy.gpuPool], count: 1 } };
          const result = request.method === 'initialize' ? { protocolVersion: request.params.protocolVersion, capabilities: {} }
            : request.method === 'tools/list' ? { tools: [] }
            : { structuredContent: request.params.name === 'get-endpoint' ? remote
              : { gpus: [{ id: policy.gpuType, pool: policy.gpuPool, price: { serverless: 0.1 } }] } };
          return Response.json({ jsonrpc: '2.0', id: request.id, result });
        }
        if (addr.pathname.endsWith('/health')) return Response.json({ workers: { idle: 0, running: 0 }, jobs: { inProgress: 0, inQueue: 0 } });
        if (addr.pathname.endsWith('/run')) {
          models.push(JSON.parse(String(init?.body)).input.model);
          return Response.json({ id: 'fixture-job' });
        }
        return Response.json({ status: 'COMPLETED', executionTime: 3300,
          output: { glb_gz_b64: gzipSync(fixtureGlb()).toString('base64') } });
      }, { preconnect: () => {} }),
    });
    const result = await engine.generate(Buffer.from('photo'), { refHeightM: 1 }, {
      signal: new AbortController().signal, onStage: e => stages.push(e.stage),
    });
    expect(result).toMatchObject({ ok: true, stage: 'quality', faces: 1, source: 'own-key' });
    expect(stages).toEqual(['preview', 'quality']);
    expect(models).toEqual(['triposr', 'trellis2']);
    expect(JSON.stringify({ result, logs })).not.toContain(secret);
    expect(await engine.availability({ ...approval, seatsPath: join(root, 'seats.json'), ownSecretRef: policy.secretRef, readSecret: async () => secret }))
      .toMatchObject({ ok: false, need: 'setup' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  { cap: 300_000, holds: false, calls: ['preview', 'quality'], ok: false },
  { cap: 300_000, holds: true, calls: ['preview'], ok: false },
  { cap: 600_000, holds: false, calls: ['preview', 'quality'], ok: true },
])('relay seat ceiling %#', async ({ cap, holds, calls, ok }) => {
  const root = await mkdtemp(join(tmpdir(), 'atelier-seat-ceiling-'));
  try {
    const relay = 'https://relay.example.test';
    const job = 'image-to-3d';
    const hold = 233_400; // Source: mission fixture for a 600 s hold on the classroom endpoint
    const seatsPath = join(root, 'seats.json');
    await writeFile(seatsPath, JSON.stringify({ pending: [], seats: [{
      relay, token: 'synthetic-seat', jobs: [job], grant: 'fixture', seat: 'fixture', from: 'Fixture',
      until: '2027-01-01T00:00:00Z', redeemedAt: '2026-12-14T00:00:00Z',
    }] }));
    let leftMicros = cap;
    const submitted: string[] = [];
    const stages: string[] = [];
    const engine = runpodEngine({
      policy, seatsPath, now: () => new Date('2026-12-14T00:00:00Z'),
      limitMicros: 1, // Source: synthetic local limit that must not constrain a seat
      outPath: stage => join(root, stage + '.glb'),
      fetch: Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
        const request = new Request(url, init);
        const path = new URL(request.url).pathname;
        if (path === '/v1/grant/files/run_1') return new Response(new Uint8Array(fixtureGlb()));
        if (path !== '/v1/grant/run') throw new Error('Unexpected route');
        const { input } = await request.json();
        submitted.push(input.model);
        if (leftMicros < hold) return Response.json({ error: { code: 'seat-cap-reached' } }, { status: 402 });
        leftMicros -= hold;
        return Response.json({ ok: true, cost: '$0.2334', output: { modelUrl: relay + '/v1/grant/files/run_1' },
          badge: { leftMicros, ...(holds ? { holds: { [job]: hold } } : {}) } });
      }, { preconnect: () => {} }),
    });
    const result = await engine.generate(Buffer.from('photo'), { refHeightM: 1 }, {
      signal: new AbortController().signal, onStage: asset => stages.push(asset.stage),
    });
    expect(submitted).toEqual([...calls]);
    expect(result).toMatchObject(ok ? { ok, stage: 'quality', costMicros: hold * 2 } : { ok, reason: 'budget', costMicros: hold });
    expect(stages).toEqual(ok ? ['preview', 'quality'] : ['preview']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
