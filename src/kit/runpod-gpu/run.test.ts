import { expect, test } from 'bun:test';
import type { GpuEvent, GpuPolicy } from './contract.js';
import { runImageTo3d } from './run.js';

const fixturePolicy: GpuPolicy = {
  mcpUrl: 'https://mcp.example.test/', serverlessUrl: 'https://jobs.example.test/v2/',
  gpuPool: 'synthetic-pool', gpuType: 'synthetic-gpu', model: 'synthetic-model',
  secretRef: 'test-key', idleSeconds: 5, pollMs: 100, requestMs: 1000,
};
const fixtureApproval = {
  line: 'synthetic-approval', endpoint: 'synthetic-endpoint', workerImage: 'synthetic-worker', maxSeconds: 60, startupSeconds: 60, // 출처: 내부 문서 `MANUAL-runpod-mcp-gpu` synthetic admission row for the secret failure test
  maxMicros: 100_000, microsPerSecond: 100, // 출처: 내부 문서 `MANUAL-runpod-mcp-gpu` synthetic admission row for the secret failure test
};

test('a failed secret read records a safe failure before either provider is contacted', async () => {
  const events: GpuEvent[] = [];
  const key = 'synthetic-secret-value';
  const result = await runImageTo3d(fixturePolicy, fixtureApproval, 'image', {
    readSecret: async () => { throw new Error(key); },
    reserve: () => true, record: event => events.push(event),
    signal: new AbortController().signal,
    fetch: Object.assign(async () => { throw new Error('unexpected fetch'); }, { preconnect: () => {} }),
  });
  expect(result).toEqual({ ok: false, reason: 'secret' });
  expect(events).toContainEqual({ kind: 'failed', reason: 'secret' });
  expect(JSON.stringify(events)).not.toContain(key);
});

import { gzipSync } from 'node:zlib';
import { readInlineGlb } from './run.js';

test('inline output decodes GLB and rejects malformed or oversized data', () => {
  const glb = Buffer.alloc(20); // Source: glTF 2.0 GLB container layout header-only fixture
  glb.write('glTF');
  glb.writeUInt32LE(2, 4); // Source: glTF 2.0 GLB container layout header-only fixture
  glb.writeUInt32LE(20, 8); // Source: glTF 2.0 GLB container layout header-only fixture
  const zip = (bytes: Buffer) => gzipSync(bytes).toString('base64');
  expect(readInlineGlb(zip(glb), 20)).toEqual(glb); // Source: header-only GLB fixture at its exact byte limit
  expect(readInlineGlb(zip(glb), 19)).toBeNull(); // Source: header-only GLB fixture with a limit one byte below its length
  expect(readInlineGlb(zip(Buffer.alloc(20)), 20)).toBeNull(); // Source: inline GLB rejection fixture uses the header-only byte limit
  expect(readInlineGlb('AAAA', 20)).toBeNull(); // Source: inline GLB rejection fixture uses the header-only byte limit
});

test('completed Serverless job accepts worker gzip and preserves the URL route', async () => {
  const glb = Buffer.alloc(20); // Source: glTF 2.0 GLB container layout header-only fixture
  glb.write('glTF');
  glb.writeUInt32LE(2, 4); // Source: glTF 2.0 GLB container layout header-only fixture
  glb.writeUInt32LE(20, 8); // Source: glTF 2.0 GLB container layout header-only fixture
  const encoded = gzipSync(glb).toString('base64');
  const modelUrl = 'https://models.example.test/file.glb';
  const secret = 'synthetic-transport-secret';
  for (const output of [{ glb_gz_b64: encoded, cold: true }, { modelUrl }, { glb_gz_b64: 'AAAA' }]) {
    const jobs: unknown[] = [];
    const events: GpuEvent[] = [];
    const endpoint = fixtureApproval.endpoint;
    const worker = { model: 'triposr', texture_size: 1024, decimation: 100000, seed: 42 } as const; // Source: graphs/policies/booth-studio-gen3d.yaml worker input defaults
    const result = await runImageTo3d(fixturePolicy, fixtureApproval, 'photo', {
      readSecret: async () => secret, reserve: () => true, record: event => events.push(event),
      signal: new AbortController().signal,
      fetch: Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
        const addr = new URL(String(url));
        if (addr.hostname === 'mcp.example.test') {
          const request = JSON.parse(String(init?.body));
          if (request.method.startsWith('notifications/')) return new Response(null, { status: 202 }); // Source: MCP Streamable HTTP notification acknowledgement
          const remote = { id: endpoint, type: 'QUEUE', flashboot: 'OFF', image: fixtureApproval.workerImage,
            workers: { min: 0, max: 1, idleTimeout: 5, initTimeout: 60 }, gpu: { pools: [fixturePolicy.gpuPool], count: 1 } }; // Source: 내부 문서 `MANUAL-runpod-mcp-gpu` endpoint admission contract with fixturePolicy.idleSeconds and fixtureApproval.startupSeconds
          const result = request.method === 'initialize' ? { protocolVersion: request.params.protocolVersion, capabilities: {} }
            : request.method === 'tools/list' ? { tools: [] }
            : { structuredContent: request.params.name === 'get-endpoint' ? remote
              : { gpus: [{ id: fixturePolicy.gpuType, pool: fixturePolicy.gpuPool, price: { serverless: 0.1 } }] } }; // Source: 내부 문서 `MANUAL-runpod-mcp-gpu` GPU catalog response with a synthetic serverless price
          return Response.json({ jsonrpc: '2.0', id: request.id, result });
        }
        if (addr.pathname.endsWith('/health')) return Response.json({ workers: { idle: 0, running: 0 }, jobs: { inProgress: 0, inQueue: 0 } }); // Source: 내부 문서 `MANUAL-runpod-mcp-gpu` drained Serverless health response
        if (addr.pathname.endsWith('/run')) {
          jobs.push(JSON.parse(String(init?.body)).input);
          return Response.json({ id: 'synthetic-job' });
        }
        return Response.json({ status: 'COMPLETED', executionTime: 3300, output }); // Source: graphs/policies/booth-studio-gen3d.yaml preview warm p50 in milliseconds
      }, { preconnect: () => {} }),
    }, 'modelUrl' in output ? undefined : worker);
    if ('modelUrl' in output) {
      expect(result).toEqual({ ok: true, modelUrl });
      expect(jobs).toEqual([{ image_base64: 'photo' }]);
    } else {
      expect(result).toEqual(output.cold ? { ok: true, glb, cold: true } : { ok: false, reason: 'provider' });
      expect(jobs).toEqual([{ image_b64: 'photo', ...worker }]);
    }
    expect(JSON.stringify({ result, events })).not.toContain(secret);
  }
});
