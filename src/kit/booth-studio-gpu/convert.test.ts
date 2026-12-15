// BOOTH-STUDIO-GPU-SOURCE focused tests — one photo → one 3D asset through the real route code:
// own key → granted seat, with independent checks for the own-key ceiling and the relay hold.
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import boothPolicy from '../../../graphs/policies/booth-studio-gen3d.yaml';
import { convertPhotoTo3d, glbBytes, type RouteEvent } from './convert.js';
import type { SeatEntry } from '../compute-grant/client.js';
import { loadGrantPolicy, holdMicros, parseUsd } from '../compute-grant/policy.js';
import type { GpuPolicy } from '../runpod-gpu/contract.js';

const PHOTO = Buffer.from('fake-photo-bytes-for-the-booth-prop', 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'booth-studio-gpu-'));
const outPath = (name: string) => join(dir, name, 'prop.glb');
const seatsPath = (name: string) => join(dir, name, 'seats.json');
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const POLICY: GpuPolicy = {
  mcpUrl: 'https://mcp.example.test/', serverlessUrl: 'https://jobs.example.test/v2/',
  gpuPool: 'synthetic-pool', gpuType: 'synthetic-gpu', model: 'synthetic-model',
  secretRef: 'test-key', idleSeconds: 5, pollMs: 100, requestMs: 1000,
};
const APPROVAL = {
  line: 'synthetic-approval', endpoint: 'synthetic-endpoint', workerImage: 'synthetic-worker',
  maxSeconds: 60, startupSeconds: 60, maxMicros: 100_000, microsPerSecond: 100, // 출처: 내부 문서 `BOOTH-STUDIO` §2 — synthetic approval row for the fake remote tier; 100_000 micro-USD mirrors the $0.10 per-conversion ceiling
};

function seatEntry(until: string): SeatEntry {
  return {
    relay: 'http://relay.test', grant: 'grant-1', seat: 'seat-1',
    token: 'egs_t000000000000000000000000000000000',
    from: 'Owner', jobs: ['image-to-3d'], until, redeemedAt: '2026-12-20T10:00:00Z',
  };
}
function writeSeats(path: string, seats: SeatEntry[]): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ seats, pending: [] }, null, 2)}\n`);
}

/** A fake remote tier: the seat relay's /v1/grant/run answers, the model host serves a valid GLB. */
function fakeRemote(glb: Buffer, cost: string): typeof globalThis.fetch {
  return Object.assign(async (url: string | URL | Request) => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (href.includes('/v1/grant/run')) {
      return new Response(JSON.stringify({ ok: true, job: 'image-to-3d', output: { modelUrl: 'http://relay.test/v1/grant/files/run_1', format: 'glb' }, cost, left: '$0.97', seconds: 36 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(new Uint8Array(glb), { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
  }, { preconnect: () => {} });
}

/** A valid GLB the fake model host serves — built the same way the real provider's bytes arrive. */
function remoteGlb(): Buffer {
  const json = Buffer.from('{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"accessors":[{"bufferView":0,"componentType":5126,"count":1,"type":"VEC3"}],"bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":96}],"buffers":[{"byteLength":96}]}', 'utf8');
  const jsonPad = (4 - (json.length % 4)) % 4;
  const total = 12 + 8 + json.length + jsonPad + 8 + 96;
  const buf = Buffer.alloc(total);
  buf.writeUInt32LE(0x46546c67, 0);
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(total, 8);
  buf.writeUInt32LE(json.length + jsonPad, 12);
  buf.writeUInt32LE(0x4e4f534a, 16);
  json.copy(buf, 20);
  const binOffset = 20 + json.length + jsonPad;
  buf.writeUInt32LE(96, binOffset);
  buf.writeUInt32LE(0x004e4942, binOffset + 4);
  return buf;
}

describe('BOOTH-STUDIO-GPU-SOURCE — granted seat route', () => {
  test('one photo → one GLB via a granted seat at $0.03 (≤ $0.10)', async () => {
    const glb = remoteGlb();
    writeSeats(seatsPath('seat-happy'), [seatEntry('2027-01-05T23:59:59Z')]);
    const events: RouteEvent[] = [];
    const out = outPath('seat-happy');
    const result = await convertPhotoTo3d(PHOTO, {
      outPath: out, seatsPath: seatsPath('seat-happy'), policy: POLICY, approval: APPROVAL,
      fetch: fakeRemote(glb, '$0.03'), onEvent: (e) => events.push(e),
    });
    expect(result.ok).toBe(true);
    expect(result.source).toBe('seat');
    expect(result.costMicros).toBe(30_000);
    expect(result.costMicros).toBeLessThanOrEqual(100_000);
    expect(result.path).toBe(out);
    const written = readFileSync(out);
    expect(glbBytes(written)).toBe(true);
    expect(written.length).toBe(glb.length);
    expect(events.filter((e) => e.kind === 'source').map((e) => e.source)).toEqual(['seat']);
    expect(events).toContainEqual({ kind: 'converted', source: 'seat', path: out, costMicros: 30_000 });
  });

  test('a seat run over the relay hold is refused, no unrelated GLB is written, and the 0.42 USD spend is reported', async () => {
    writeSeats(seatsPath('seat-over'), [seatEntry('2027-01-05T23:59:59Z')]);
    const events: RouteEvent[] = [];
    const out = outPath('seat-over');
    const result = await convertPhotoTo3d(PHOTO, {
      outPath: out, seatsPath: seatsPath('seat-over'), policy: POLICY, approval: APPROVAL,
      fetch: fakeRemote(remoteGlb(), '$0.42'), onEvent: (e) => events.push(e),
    });
    expect(result.ok).toBe(false);
    // the failed paid attempt is still reported: the conversion spent $0.42 even though no GLB was written
    expect(result.costMicros).toBe(420_000);
    expect(result.attempts).toEqual([{ source: 'seat', ok: true, costMicros: 420_000 }]);
    expect(existsSync(out)).toBe(false);
    expect(events.some((e) => e.kind === 'fallback' && e.from === 'seat' && e.reason === 'budget')).toBe(true);
  });

  test('an expired seat is not a seat: no synthetic GLB is written', async () => {
    writeSeats(seatsPath('seat-expired'), [seatEntry('2026-12-01T00:00:00Z')]);
    const events: RouteEvent[] = [];
    const out = outPath('seat-expired');
    const result = await convertPhotoTo3d(PHOTO, {
      outPath: out, seatsPath: seatsPath('seat-expired'), policy: POLICY, approval: APPROVAL,
      fetch: fakeRemote(remoteGlb(), '$0.03'), onEvent: (e) => events.push(e),
    });
    expect(result.ok).toBe(false);
    expect(result.costMicros).toBe(0);
    expect(existsSync(out)).toBe(false);
    expect(events.some((e) => e.kind === 'fallback' && e.reason === 'no-seat')).toBe(true);
  });

  test('the real compute-grant policy declares the serverless image-to-3d models and hold', () => {
    const job = loadGrantPolicy().jobs['image-to-3d']!;
    expect(job.provider).toBe('runpod-serverless');
    expect(job.serverless?.models).toEqual({ preview: 'triposr', quality: 'trellis2' });
    expect(job.serverless?.defaultModel).toBe('quality');
    expect(holdMicros(job)).toBe(166_667); // Source: compute-grant.yaml, 600 s at $1/h rounded up to micro-USD.
    expect(boothPolicy.gen3d.max_conversion_micros).toBe(parseUsd('$0.10'));
    expect(parseUsd('$0.10')).toBe(100_000);
  });
});

describe('BOOTH-STUDIO-GPU-SOURCE — own key route (review must-fix: the call\'s own ref · budget before each attempt)', () => {
  /** Records which refs were read and which bearer tokens reached the network — values are compared, never printed. */
  function probe() {
    const refs: string[] = [];
    const bearers: string[] = [];
    const fetchImpl = Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
      const h = new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined));
      const auth = h.get('authorization');
      if (auth) bearers.push(auth.replace(/^Bearer /, ''));
      return new Response('{}', { status: 503 });
    }, { preconnect: () => {} }) as typeof globalThis.fetch;
    const readSecret = async (ref: string) => { refs.push(ref); return ref === 'person-key' ? 'value-of-person-key' : ref === 'test-key' ? 'value-of-policy-key' : null; };
    return { refs, bearers, fetchImpl, readSecret };
  }

  test('two different refs: the key named by the call\'s own ref is the one read and sent — never policy.secretRef', async () => {
    const p = probe();
    writeSeats(seatsPath('own-ref'), []);
    const result = await convertPhotoTo3d(PHOTO, {
      outPath: outPath('own-ref'), seatsPath: seatsPath('own-ref'), policy: POLICY, approval: APPROVAL,
      ownSecretRef: 'person-key', readSecret: p.readSecret, fetch: p.fetchImpl,
    });
    expect(POLICY.secretRef).toBe('test-key');
    expect(p.refs).toEqual(['person-key']);
    expect(p.bearers.length).toBeGreaterThan(0);
    expect(p.bearers.every((b) => b === 'value-of-person-key')).toBe(true);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('value-of-');
  });

  test('an own ref with no stored key does not fall back to the policy key', async () => {
    const p = probe();
    writeSeats(seatsPath('own-missing'), []);
    const events: RouteEvent[] = [];
    await convertPhotoTo3d(PHOTO, {
      outPath: outPath('own-missing'), seatsPath: seatsPath('own-missing'), policy: POLICY, approval: APPROVAL,
      ownSecretRef: 'someone-else', readSecret: p.readSecret, fetch: p.fetchImpl, onEvent: (e) => events.push(e),
    });
    expect(p.refs).toEqual(['someone-else']);
    expect(p.bearers).toEqual([]);
    expect(events).toContainEqual({ kind: 'fallback', from: 'own-key', reason: 'run-failed', detail: 'secret' });
  });

  test('the approval ceiling is capped to the budget left BEFORE the run: an approval above $0.10 is refused with no network call', async () => {
    const p = probe();
    const fetchImpl = Object.assign(mock(p.fetchImpl), { preconnect: p.fetchImpl.preconnect });
    writeSeats(seatsPath('own-budget'), []);
    const recorded: unknown[] = [];
    const result = await convertPhotoTo3d(PHOTO, {
      outPath: outPath('own-budget'), seatsPath: seatsPath('own-budget'), policy: POLICY,
      limitMicros: boothPolicy.gen3d.max_conversion_micros,
      // worst case (60 + 60 + 5) s × 1000 µ$/s = $0.125 > $0.10 — its own maxMicros ($1) would have let it run
      approval: { ...APPROVAL, maxMicros: 1_000_000, microsPerSecond: 1_000 },
      ownSecretRef: 'person-key', readSecret: p.readSecret, fetch: fetchImpl, record: (e) => recorded.push(e),
    });
    expect(recorded).toContainEqual({ kind: 'failed', reason: 'budget' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(p.bearers).toEqual([]);
    expect(result.costMicros).toBe(0);
    expect(result.attempts).toEqual([{ source: 'own-key', ok: false, costMicros: 0 }]);
  });
});

test('progressive conversion leaves the photo in place when no GPU route is available', async () => {
  const fetchImpl = Object.assign(async () => { throw new Error('unexpected network request'); }, { preconnect: () => {} });
  const result = await convertPhotoTo3d(PHOTO, {
    outPath: outPath('photo-fallback'),
    seatsPath: seatsPath('photo-fallback'),
    policy: POLICY,
    approval: APPROVAL,
    ownSecretRef: POLICY.secretRef,
    readSecret: async () => null,
    fetch: fetchImpl,
    worker: { model: 'triposr', texture_size: 1024, decimation: 100000, seed: 42 }, // Source: graphs/policies/booth-studio-gen3d.yaml worker input defaults
  });
  expect(result.ok).toBe(false);
  expect(result.path).toBeUndefined();
  expect(result.costMicros).toBe(0); // Source: own-key pre-submission failure fixture reserves no cost
  expect(result.attempts).toEqual([{ source: 'own-key', ok: false, costMicros: 0 }]); // Source: own-key pre-submission failure fixture reserves no cost
});

test.each(['budget-exhausted', 'seat-cap-reached'])('relay %s maps to the budget notice', async code => {
  writeSeats(seatsPath(code), [seatEntry('2027-01-05T23:59:59Z')]);
  const events: RouteEvent[] = [];
  const fetchImpl = Object.assign(async () => Response.json({ error: { code } }, { status: 402 }), { preconnect() {} });
  const result = await convertPhotoTo3d(PHOTO, {
    outPath: outPath(code), seatsPath: seatsPath(code), policy: POLICY, approval: APPROVAL,
    fetch: fetchImpl, onEvent: event => events.push(event),
  });
  expect(result.reason).toBe('budget');
  expect(events).toContainEqual({ kind: 'fallback', from: 'seat', reason: 'budget', detail: 'budget' });
});
