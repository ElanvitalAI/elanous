import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import computeGrantPolicy from '../../../graphs/policies/compute-grant.yaml';
import { readSeats, redeemCode, runGen3dOnSeat, seatsFile } from '../compute-grant/client.js';
import { gen3d } from './commands/gen3d.js';
import { parseGrantPolicy } from '../compute-grant/policy.js';
import { meshyAdapter } from '../compute-grant/providers.js';
import { makeGrantRelay } from '../compute-grant/relay.js';
import { GrantStore } from '../compute-grant/store.js';
import { gen3dRecoveryFixture, FAKE_MESHY_GLB, FAKE_MESHY_JPEG } from '../../ux-sim/sim-world/simkit/atelier-gen3d-recover.js';
import { createStudioRegistry } from './registry.js';
import { createStudioServer } from './server.js';
import { createSeatGen3dRunner, pickSeatJob } from './runner-seat.js';

const RELAY = 'http://relay.test';
const FAKE_KEY = 'msy_SYNTHETIC_STUDIO_CONNECT_TEST_KEY';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 7)]);
const GLB = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(32, 1)]);

const shippedMeshyJob = computeGrantPolicy.jobs['image-to-3d-meshy'];
const runCostMicros = Math.round(shippedMeshyJob.usd_per_run * 1e6);
const jobPolicy = parseGrantPolicy({
  relay: { redeem_per_peer_per_min: computeGrantPolicy.relay.redeem_per_peer_per_min },
  jobs: { 'image-to-3d-meshy': shippedMeshyJob },
});

async function withSeatWorld<T>(run: (world: {
  dir: string;
  seatsPath: string;
  photo: string;
  outDir: string;
  code: string;
  now: () => number;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  relayRunCalls: () => number;
  store: GrantStore;
  grantId: string;
}) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'runner-seat-'));
  try {
    let clock = Date.parse('2027-01-04T01:00:00Z');
    const now = () => clock;
    const store = new GrantStore(':memory:', () => new Date(now()));
    const meshyFetch = async (url: string, init: RequestInit): Promise<Response> => {
      const u = new URL(url);
      if (init.method === 'POST' && u.pathname === '/openapi/v1/image-to-3d') {
        return Response.json({ result: 'meshy-task-1' }, { status: 202 });
      }
      if (u.pathname === '/openapi/v1/image-to-3d/meshy-task-1') {
        return Response.json({
          id: 'meshy-task-1',
          status: 'SUCCEEDED',
          model_urls: { glb: 'https://assets.meshy.test/meshy-task-1/model.glb' },
        });
      }
      return new Response('not-found', { status: 404 });
    };
    const relay = makeGrantRelay({
      store,
      policy: () => jobPolicy,
      adapters: {
        meshy: meshyAdapter({
          fetch: meshyFetch,
          sleep: async (ms) => { clock += ms; },
          now,
          pollMs: 100,
          apiBase: 'https://api.meshy.test',
        }),
      },
      keyFor: async () => FAKE_KEY,
      peer: () => 'p',
      record: () => {},
      now,
    });
    let runCalls = 0;
    const fetchImpl = async (url: string, init?: RequestInit) => {
      if (url.startsWith(RELAY)) {
        if (url.endsWith('/v1/grant/run')) runCalls++;
        return relay.handle(new Request(url, init));
      }
      return new Response(GLB, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    };
    const grant = store.createGrant({
      label: 'Class 3D',
      provider: 'meshy',
      secretRef: 'meshy-class',
      budgetMicros: runCostMicros * 10,
      perSeatMicros: runCostMicros * 2,
      expiresAt: '2027-01-04T14:59:59.000Z',
      allow: ['image-to-3d-meshy'],
      runsPerHour: computeGrantPolicy.defaults.runs_per_seat_per_hour,
      concurrent: computeGrantPolicy.defaults.concurrent_per_seat,
    });
    const code = store.share(grant.id, 5, null).code;
    const seatsPath = seatsFile(join(dir, 'instance'));
    const photo = join(dir, 'chair.jpg');
    const outDir = join(dir, 'out');
    await mkdir(outDir, { recursive: true });
    await writeFile(photo, JPEG);
    return await run({
      dir, seatsPath, photo, outDir, code, now,
      fetch: fetchImpl, relayRunCalls: () => runCalls, store, grantId: grant.id,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('pickSeatJob prefers image-to-3d-meshy over image-to-3d, ignores expired seats when active exists, and returns seat-ended when all allowed seats expired', () => {
  const now = Date.parse('2027-01-04T01:00:00Z');
  const future = '2027-01-04T14:59:59.000Z';
  const past = '2026-01-01T00:00:00.000Z';
  const mk = (jobs: string[], until = future) => ({
    relay: RELAY, grant: 'g', seat: 's', token: 'egs_test', from: 'Class', jobs, until, redeemedAt: past,
  });
  expect(pickSeatJob([mk(['image-to-3d']), mk(['image-to-3d-meshy'])], now)).toMatchObject({
    ok: true, job: { id: 'image-to-3d-meshy' },
  });
  expect(pickSeatJob([mk(['image-to-3d'])], now)).toMatchObject({
    ok: true, job: { id: 'image-to-3d' },
  });
  expect(pickSeatJob([mk(['image-to-3d-meshy'], past), mk(['image-to-3d'], future)], now)).toMatchObject({
    ok: true, job: { id: 'image-to-3d' },
  });
  expect(pickSeatJob([mk(['image-to-3d-meshy'], past)], now)).toEqual({ ok: false, refusal: 'seat-ended' });
  expect(pickSeatJob([mk(['image-to-3d'], past), mk(['text-to-3d'], future)], now)).toEqual({ ok: false, refusal: 'seat-ended' });
  expect(pickSeatJob([mk(['text-to-3d'])], now)).toEqual({ ok: false, refusal: 'no-credit' });
  expect(pickSeatJob([], now)).toEqual({ ok: false, refusal: 'no-credit' });
});

test('runner-seat drives real runGen3dOnSeat through gen3d MCP tool and returns GLB path and remaining credit', () =>
  withSeatWorld(async ({ dir, seatsPath, photo, outDir, code, now, fetch }) => {
    const redeemed = await redeemCode(`${RELAY}/g/${code}`, {
      install: 'install-atelier-1',
      name: 'atelier',
      seatsPath,
      fetch,
      want: ['credits'],
    });
    expect(redeemed.ok).toBe(true);
    const token = readSeats(seatsPath)[0]!.token;
    const server = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: createSeatGen3dRunner({ seatsPath, fetch, now }),
    });
    const res = await server({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo, out_dir: outDir } },
    });
    const payload = res?.result as { isError: boolean; structuredContent: { glb_path: string; engine: string; source: string; left?: string } };
    expect(payload.isError).toBe(false);
    expect(payload.structuredContent.engine).toBe('meshy');
    expect(payload.structuredContent.source).toBe('seat');
    expect(payload.structuredContent.left).toBe('$0.60');
    expect(payload.structuredContent.glb_path).toBe(join(outDir, 'chair.glb'));
    expect((await readFile(payload.structuredContent.glb_path)).subarray(0, 4).toString()).toBe('glTF');
    expect(JSON.stringify(res)).not.toContain(token);
  }));

test('runner-seat refuses missing seat with no-credit and >4 MiB photo with bad-image before calling the relay', () =>
  withSeatWorld(async ({ dir, seatsPath, photo, outDir, code, now, fetch, relayRunCalls }) => {
    const server = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: createSeatGen3dRunner({ seatsPath, fetch, now }),
    });
    const noSeat = await server({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo, out_dir: outDir } },
    });
    expect((noSeat?.result as { structuredContent: { code: string } }).structuredContent.code).toBe('no-credit');
    expect(relayRunCalls()).toBe(0);

    await redeemCode(`${RELAY}/g/${code}`, {
      install: 'install-atelier-2',
      name: 'atelier',
      seatsPath,
      fetch,
      want: ['credits'],
    });
    const cap = computeGrantPolicy.jobs['image-to-3d-meshy'].max_image_bytes;
    const oversize = join(dir, 'oversize.jpg');
    await writeFile(oversize, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(cap + 1 - 4, 7)]));
    const tooBig = await server({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: oversize, out_dir: outDir } },
    });
    expect((tooBig?.result as { structuredContent: { code: string } }).structuredContent.code).toBe('bad-image');
    expect(relayRunCalls()).toBe(0);
  }));

test('runner-seat returns seat-ended without calling the relay when all allowed seats are expired', () =>
  withSeatWorld(async ({ dir, seatsPath, photo, outDir, code, fetch, relayRunCalls }) => {
    await redeemCode(`${RELAY}/g/${code}`, {
      install: 'install-atelier-expired',
      name: 'atelier',
      seatsPath,
      fetch,
      want: ['credits'],
    });
    const server = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: createSeatGen3dRunner({
        seatsPath,
        fetch,
        now: () => Date.parse('2027-01-05T00:00:00Z'),
      }),
    });
    const ended = await server({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo, out_dir: outDir } },
    });
    expect((ended?.result as { structuredContent: { code: string } }).structuredContent.code).toBe('seat-ended');
    expect(relayRunCalls()).toBe(0);
  }));

test('runner-seat passes through seat-ended when the class grant is revoked', () =>
  withSeatWorld(async ({ dir, seatsPath, photo, outDir, code, now, fetch, store, grantId }) => {
    await redeemCode(`${RELAY}/g/${code}`, {
      install: 'install-atelier-3',
      name: 'atelier',
      seatsPath,
      fetch,
      want: ['credits'],
    });
    store.revokeGrant(grantId);
    const server = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: createSeatGen3dRunner({ seatsPath, fetch, now }),
    });
    const ended = await server({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo, out_dir: outDir } },
    });
    expect((ended?.result as { structuredContent: { code: string } }).structuredContent.code).toBe('seat-ended');
  }));

test('runner-seat falls back to image-to-3d with runpod engine and maps quality to stage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runner-seat-runpod-'));
  try {
    const seatsPath = seatsFile(join(dir, 'instance'));
    await mkdir(join(dir, 'instance', 'compute-grant'), { recursive: true });
    await writeFile(seatsPath, JSON.stringify({
      seats: [{
        relay: RELAY,
        grant: 'g-runpod',
        seat: 's-runpod',
        token: 'egs_runpod_test',
        from: 'Class',
        jobs: ['image-to-3d'],
        until: '2027-01-04T14:59:59.000Z',
        redeemedAt: '2027-01-04T00:00:00.000Z',
      }],
      pending: [],
    }));
    const photo = join(dir, 'booth.jpg');
    const outDir = join(dir, 'out');
    await writeFile(photo, JPEG);
    let capturedBody: { job?: string; input?: { model?: string } } | undefined;
    const fetchImpl = async (url: string, init?: RequestInit) => {
      if (url === `${RELAY}/v1/grant/run`) {
        capturedBody = JSON.parse(String(init?.body)) as { job?: string; input?: { model?: string } };
        return Response.json({
          output: { modelUrl: `${RELAY}/v1/grant/files/run-1` },
          left: '$1.50',
        });
      }
      return new Response(GLB, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    };
    const server = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: createSeatGen3dRunner({
        seatsPath,
        fetch: fetchImpl,
        now: () => Date.parse('2027-01-04T01:00:00Z'),
      }),
    });
    const res = await server({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo, quality: 'high', out_dir: outDir } },
    });
    const payload = res?.result as { isError: boolean; structuredContent: { glb_path: string; engine: string; source: string; left?: string } };
    expect(capturedBody?.job).toBe('image-to-3d');
    expect(capturedBody?.input?.model).toBe('quality');
    expect(payload.isError).toBe(false);
    expect(payload.structuredContent.engine).toBe('runpod');
    expect(payload.structuredContent.source).toBe('seat');
    expect(payload.structuredContent.left).toBe('$1.50');
    expect(payload.structuredContent.glb_path).toBe(join(outDir, 'booth.glb'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('gen3d refuses an invalid GLB returned via an existing glb_path without deleting or altering the original file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gen3d-bad-path-'));
  try {
    const photo = join(dir, 'chair.jpg');
    const existingFile = join(dir, 'chair.glb');
    const originalBytes = Buffer.from('not-a-gltf-existing-user-data');
    await writeFile(photo, JPEG);
    await writeFile(existingFile, originalBytes);
    const server = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: {
        run: async () => ({ glb_path: existingFile, engine: 'meshy', source: 'seat' }),
      },
    });
    const res = await server({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo } },
    });
    expect((res?.result as { structuredContent: { code: string } }).structuredContent.code).toBe('engine-unavailable');
    expect(await readFile(existingFile)).toEqual(originalBytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('runner-seat searches multiple seatsPaths in order and runs on the first file with an active seat', () =>
  withSeatWorld(async ({ dir, seatsPath: atelierSeats, photo, outDir, code, now, fetch, relayRunCalls }) => {
    const desktopSeats = seatsFile(join(dir, 'desktop-empty'));
    const expiredSeats = seatsFile(join(dir, 'desktop-expired'));
    await mkdir(join(dir, 'desktop-expired', 'compute-grant'), { recursive: true });
    await writeFile(expiredSeats, JSON.stringify({
      seats: [{
        relay: RELAY,
        grant: 'g-expired',
        seat: 's-expired',
        token: 'egs_expired_first_file',
        from: 'Expired Class',
        jobs: ['image-to-3d-meshy'],
        until: '2026-01-01T00:00:00.000Z',
        redeemedAt: '2025-12-01T00:00:00.000Z',
      }],
      pending: [],
    }));

    const redeemed = await redeemCode(`${RELAY}/g/${code}`, {
      install: 'install-atelier-multi',
      name: 'atelier',
      seatsPath: atelierSeats,
      fetch,
      want: ['credits'],
    });
    expect(redeemed.ok).toBe(true);
    const activeToken = readSeats(atelierSeats)[0]!.token;
    const expiredToken = 'egs_expired_first_file';

    // 1. First file empty, second file has active seat → runs on second file.
    const emptyFirstRunner = createSeatGen3dRunner({ seatsPaths: [desktopSeats, atelierSeats], fetch, now });
    const serverEmptyFirst = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: emptyFirstRunner,
    });
    const res1 = await serverEmptyFirst({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo, out_dir: outDir } },
    });
    const payload1 = res1?.result as { isError: boolean; structuredContent: { engine: string; source: string; glb_path: string; left?: string } };
    expect(payload1.isError).toBe(false);
    expect(payload1.structuredContent.engine).toBe('meshy');
    expect(payload1.structuredContent.source).toBe('seat');
    expect(payload1.structuredContent.left).toBe('$0.60');
    expect(JSON.stringify(res1)).not.toContain(activeToken);
    expect(JSON.stringify(res1)).not.toContain(FAKE_KEY);
    expect(relayRunCalls()).toBe(1);

    // 2. First file expired, second file has active seat → skips expired and runs on second file.
    const serverExpiredFirst = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: createSeatGen3dRunner({ seatsPaths: [expiredSeats, atelierSeats], fetch, now }),
    });
    const res2 = await serverExpiredFirst({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo, out_dir: outDir } },
    });
    expect((res2?.result as { isError: boolean }).isError).toBe(false);
    expect(JSON.stringify(res2)).not.toContain(activeToken);
    expect(JSON.stringify(res2)).not.toContain(expiredToken);
    expect(JSON.stringify(res2)).not.toContain(FAKE_KEY);
    expect(relayRunCalls()).toBe(2);

    // 3. First file expired, second file empty → returns seat-ended without calling relay.
    const serverNoActive = createStudioServer(createStudioRegistry(), {
      cwd: dir,
      runner: createSeatGen3dRunner({ seatsPaths: [expiredSeats, desktopSeats], fetch, now }),
    });
    const res3 = await serverNoActive({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'gen3d', arguments: { image_path: photo, out_dir: outDir } },
    });
    expect((res3?.result as { structuredContent: { code: string } }).structuredContent.code).toBe('seat-ended');
    expect(JSON.stringify(res3)).not.toContain(expiredToken);
    expect(JSON.stringify(res3)).not.toContain(activeToken);
    expect(relayRunCalls()).toBe(2);
  }));

test('runner-seat direct runner.run() never exposes seat tokens on success or refusal', () =>
  withSeatWorld(async ({ dir, seatsPath, photo, outDir, code, now, fetch }) => {
    const redeemed = await redeemCode(`${RELAY}/g/${code}`, {
      install: 'install-atelier-direct-token',
      name: 'atelier',
      seatsPath,
      fetch,
      want: ['credits'],
    });
    expect(redeemed.ok).toBe(true);
    const activeToken = readSeats(seatsPath)[0]!.token;

    const runner = createSeatGen3dRunner({ seatsPath, fetch, now });
    const okResult = await runner.run({ image_path: photo, quality: 'preview', out_dir: outDir }, new AbortController().signal);
    expect('refused' in okResult).toBe(false);
    expect(JSON.stringify(okResult)).not.toContain(activeToken);
    expect(JSON.stringify(okResult)).not.toContain(FAKE_KEY);

    const errRunner = createSeatGen3dRunner({
      seatsPath,
      now,
      fetch: async () => Response.json({ error: { code: 'seat-revoked', message: `revoked ${activeToken}` } }, { status: 403 }),
    });
    const refusedResult = await errRunner.run({ image_path: photo, quality: 'preview', out_dir: outDir }, new AbortController().signal);
    expect(refusedResult).toEqual({ refused: 'seat-ended' });
    expect(JSON.stringify(refusedResult)).not.toContain(activeToken);
  }));

test('runner-seat preserves safe request_id on Meshy poll-timeout, filters unsafe ids, and recovers across seatsPaths', async () => {
  const f = gen3dRecoveryFixture();
  try {
    const photo = join(f.root, 'stool.jpg');
    const outDir = join(f.root, 'recovered');
    await writeFile(photo, FAKE_MESHY_JPEG);
    const otherSeats = join(f.root, 'other-seats.json');
    const ownerSeats = join(f.root, 'owner-seats.json');
    await writeFile(otherSeats, JSON.stringify({ seats: [f.other], pending: [] }));
    await writeFile(ownerSeats, JSON.stringify({ seats: [f.owner], pending: [] }));

    // 1. Poll-timeout preserves safe request_id without leaking token/key.
    const runner = createSeatGen3dRunner({ seatsPaths: [ownerSeats], fetch: f.fetch, now: f.now });
    const timedOut = await runner.run({ image_path: photo, quality: 'preview', out_dir: outDir }, new AbortController().signal);
    expect(timedOut).toEqual({ refused: 'engine-unavailable', request_id: '0193a1b2-task-0001' });
    expect(JSON.stringify(timedOut)).not.toContain(f.owner.token);

    // 2. Unsafe request_id from a hostile/broken relay is stripped; invalid recover input never calls relay.
    let called = 0;
    const hostileRunner = createSeatGen3dRunner({
      seatsPath: ownerSeats,
      now: f.now,
      fetch: async () => {
        called++;
        return Response.json({
          error: { code: 'run-failed', message: 'private detail' },
          request_id: 'https://evil.test/private',
        }, { status: 502 });
      },
    });
    const stripped = await hostileRunner.run({ image_path: photo, quality: 'preview', out_dir: outDir }, new AbortController().signal);
    expect(stripped).toEqual({ refused: 'engine-unavailable' });
    expect(JSON.stringify(stripped)).not.toContain('private');
    called = 0;
    for (const bad of ['../req', 'a b', '', 'https://evil.test/id']) {
      expect(await hostileRunner.recover({ requestId: bad, outDir })).toEqual({ refused: 'not-found' });
    }
    expect(called).toBe(0);

    // 3. recover() searches multiple seatsPaths (skips foreign 404), maps pending -> recover-pending, then saves GLB at zero cost.
    const multiRunner = createSeatGen3dRunner({ seatsPaths: [otherSeats, ownerSeats], fetch: f.fetch, now: f.now });
    expect(await multiRunner.recover({ requestId: '0193a1b2-task-0001', outDir }))
      .toEqual({ refused: 'recover-pending', request_id: '0193a1b2-task-0001' });
    const ledgerBefore = f.ledger();
    f.meshy.state.finish = 'SUCCEEDED';
    const recovered = await multiRunner.recover({ requestId: '0193a1b2-task-0001', outDir });
    expect(recovered).toMatchObject({ engine: 'meshy', source: 'seat' });
    expect('glb_path' in recovered).toBe(true);
    if ('glb_path' in recovered) {
      expect(Buffer.compare(await readFile(recovered.glb_path), FAKE_MESHY_GLB)).toBe(0);
    }
    expect(f.ledger()).toEqual(ledgerBefore);
    expect(JSON.stringify(recovered)).not.toContain(f.owner.token);
    expect(JSON.stringify(recovered)).not.toContain(f.other.token);
  } finally {
    f.close();
  }
});

test('MCP tools/call gen3d returns request_id on timeout, recovers GLB at zero cost, and refuses bad/conflicting/foreign requests', async () => {
  const f = gen3dRecoveryFixture();
  try {
    const photo = join(f.root, 'stool.jpg');
    const outDir = join(f.root, 'mcp-recovered');
    await writeFile(photo, FAKE_MESHY_JPEG);
    const ownerSeats = join(f.root, 'owner-seats.json');
    const otherSeats = join(f.root, 'other-seats.json');
    await writeFile(ownerSeats, JSON.stringify({ seats: [f.owner], pending: [] }));
    await writeFile(otherSeats, JSON.stringify({ seats: [f.other], pending: [] }));

    const registry = createStudioRegistry();
    const ownerServer = createStudioServer(registry, {
      cwd: f.root,
      locale: 'ko',
      runner: createSeatGen3dRunner({ seatsPath: ownerSeats, fetch: f.fetch, now: f.now }),
    });
    const otherServer = createStudioServer(registry, {
      cwd: f.root,
      runner: createSeatGen3dRunner({ seatsPath: otherSeats, fetch: f.fetch, now: f.now }),
    });
    const call = async (server: ReturnType<typeof createStudioServer>, id: number, args: Record<string, unknown>) =>
      (await server({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'gen3d', arguments: args } }))?.result as {
        isError: boolean;
        structuredContent: Record<string, unknown>;
      };

    // 1. tools/list exposes request_id in gen3d inputSchema with description.
    const listed = await ownerServer({ jsonrpc: '2.0', id: 0, method: 'tools/list' });
    const gen3dTool = (listed?.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, { description?: string }> } }> })
      .tools.find((t) => t.name === 'gen3d');
    expect(gen3dTool?.inputSchema.properties.request_id?.description).toBeString();

    // 2. Poll-timeout refusal frame includes request_id.
    const timedOut = await call(ownerServer, 1, { image_path: photo, out_dir: outDir });
    expect(timedOut.isError).toBe(false);
    expect(timedOut.structuredContent).toMatchObject({ code: 'engine-unavailable', request_id: '0193a1b2-task-0001' });
    const ledgerBefore = f.ledger();

    // 3. Conflicting image_path/prompt or invalid request_id refuses with bad-arguments without hitting the relay.
    const pollsBefore = f.meshy.calls.polls;
    for (const badArgs of [
      { image_path: photo, request_id: '0193a1b2-task-0001' },
      { prompt: 'stool', request_id: '0193a1b2-task-0001' },
      { request_id: '../req' },
      { request_id: 'a b' },
      { request_id: '' },
    ]) {
      const refused = await call(ownerServer, 2, badArgs);
      expect(refused.structuredContent.code).toBe('bad-arguments');
      expect(refused.structuredContent.request_id).toBeUndefined();
    }
    expect(f.meshy.calls.polls).toBe(pollsBefore);

    // 4. Foreign seat refuses with not-found; owner seat while running refuses with recover-pending + request_id.
    expect((await call(otherServer, 3, { request_id: '0193a1b2-task-0001', out_dir: outDir })).structuredContent)
      .toMatchObject({ code: 'not-found' });
    expect((await call(ownerServer, 4, { request_id: '0193a1b2-task-0001', out_dir: outDir })).structuredContent)
      .toMatchObject({ code: 'recover-pending', request_id: '0193a1b2-task-0001' });

    // 5. Once Meshy completes, MCP gen3d { request_id } returns standard gen3d frame at zero cost and 1 create call.
    f.meshy.state.finish = 'SUCCEEDED';
    const recovered = await call(ownerServer, 5, { request_id: '0193a1b2-task-0001', out_dir: outDir });
    expect(recovered.isError).toBe(false);
    expect(recovered.structuredContent).toMatchObject({ engine: 'meshy', source: 'seat' });
    expect(typeof recovered.structuredContent.seconds).toBe('number');
    expect(typeof recovered.structuredContent.glb_path).toBe('string');
    expect(Buffer.compare(await readFile(String(recovered.structuredContent.glb_path)), FAKE_MESHY_GLB)).toBe(0);
    expect(f.ledger()).toEqual(ledgerBefore);
    expect(f.meshy.calls.creates).toBe(1);
    expect(JSON.stringify(recovered)).not.toContain(f.owner.token);

    // 6. Runner without recover() refuses with no-credit and never calls run().
    let runCalls = 0;
    const noRecoverServer = createStudioServer(registry, {
      cwd: f.root,
      runner: { run: async () => { runCalls++; return { refused: 'no-credit' }; } },
    });
    expect((await call(noRecoverServer, 6, { request_id: '0193a1b2-task-0001' })).structuredContent.code).toBe('no-credit');
    expect(runCalls).toBe(0);

    // 7. Unsafe request_id and unknown/prototype refusal codes are sanitized.
    let fakeCode = 'run-failed';
    const hostileServer = createStudioServer(registry, {
      cwd: f.root,
      runner: {
        run: async () => ({ refused: 'engine-unavailable', request_id: 'https://evil.test/private' }),
        recover: async () => ({ refused: fakeCode, request_id: 'https://evil.test/private' }),
      },
    });
    expect((await call(hostileServer, 7, { image_path: photo })).structuredContent).not.toHaveProperty('request_id');
    for (fakeCode of ['recover-expired', 'recover-exhausted', 'recover-unsupported', 'run-failed', 'toString']) {
      const res = (await call(hostileServer, 8, { request_id: '0193a1b2-task-0001' })).structuredContent;
      expect(res.code).toBe(fakeCode === 'toString' ? 'engine-unavailable' : fakeCode);
      expect(res).not.toHaveProperty('request_id');
    }
  } finally {
    f.close();
  }
});

// GEN3D-SEAT-ENGINE-FALLBACK — one class code carries a Meshy seat and a RunPod seat. A pre-hold credit refusal on Meshy moves on to RunPod;
// a refusal after a hold (or a Meshy success) does not, so nothing is paid twice.
const HTTP_PAYMENT_REQUIRED = 402;
const FALLBACK_NOW = Date.parse('2027-01-04T01:00:00Z');

type FallbackReply = 'ok' | 'budget-exhausted' | 'seat-cap-reached' | 'provider-credit-out-held';

async function withFallbackSeats(
  replies: Record<'image-to-3d-meshy' | 'image-to-3d', FallbackReply>,
  check: (run: () => Promise<Awaited<ReturnType<ReturnType<typeof createSeatGen3dRunner>['run']>>>, jobsCalled: string[]) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'runner-seat-fallback-'));
  try {
    const seatsPath = seatsFile(join(dir, 'instance'));
    await mkdir(join(dir, 'instance', 'compute-grant'), { recursive: true });
    const seat = (id: string, job: string) => ({
      relay: RELAY, grant: `g-${id}`, seat: `s-${id}`, token: `egs_${id}_test`, from: 'Class',
      jobs: [job], until: '2027-01-04T14:59:59.000Z', redeemedAt: '2027-01-04T00:00:00.000Z',
    });
    await writeFile(seatsPath, JSON.stringify({
      seats: [seat('meshy', 'image-to-3d-meshy'), seat('runpod', 'image-to-3d')],
      pending: [],
    }));
    const photo = join(dir, 'booth.jpg');
    await writeFile(photo, JPEG);
    const jobsCalled: string[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      if (url === `${RELAY}/v1/grant/run`) {
        const job = (JSON.parse(String(init?.body)) as { job: 'image-to-3d-meshy' | 'image-to-3d' }).job;
        jobsCalled.push(job);
        const reply = replies[job];
        if (reply === 'ok') return Response.json({ output: { modelUrl: `${RELAY}/v1/grant/files/${job}` }, left: '$1.00' });
        if (reply === 'provider-credit-out-held') {
          return Response.json({ error: { code: 'provider-credit-out' }, request_id: 'req-held-1' }, { status: HTTP_PAYMENT_REQUIRED });
        }
        return Response.json({ error: { code: reply } }, { status: HTTP_PAYMENT_REQUIRED });
      }
      return new Response(GLB, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    };
    const runner = createSeatGen3dRunner({ seatsPath, fetch: fetchImpl, now: () => FALLBACK_NOW });
    await check(
      () => runner.run({ image_path: photo, quality: 'preview', out_dir: join(dir, 'out') }, new AbortController().signal),
      jobsCalled,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('gen3d seat fallback: Meshy refused budget-exhausted before a hold → RunPod job runs and engine is runpod', () =>
  withFallbackSeats({ 'image-to-3d-meshy': 'budget-exhausted', 'image-to-3d': 'ok' }, async (run, jobsCalled) => {
    const result = await run();
    expect(jobsCalled).toEqual(['image-to-3d-meshy', 'image-to-3d']);
    expect('glb_path' in result && result.engine).toBe('runpod');
  }));

test('gen3d seat fallback: both engines out of credit → seat-ended after trying each once', () =>
  withFallbackSeats({ 'image-to-3d-meshy': 'budget-exhausted', 'image-to-3d': 'seat-cap-reached' }, async (run, jobsCalled) => {
    const result = await run();
    expect(jobsCalled).toEqual(['image-to-3d-meshy', 'image-to-3d']);
    expect(result).toEqual({ refused: 'seat-ended' });
  }));

test('gen3d seat fallback: Meshy success never calls RunPod', () =>
  withFallbackSeats({ 'image-to-3d-meshy': 'ok', 'image-to-3d': 'ok' }, async (run, jobsCalled) => {
    const result = await run();
    expect(jobsCalled).toEqual(['image-to-3d-meshy']);
    expect('glb_path' in result && result.engine).toBe('meshy');
  }));

test('gen3d seat fallback: a refusal after a hold (request id) ends the run without trying RunPod', () =>
  withFallbackSeats({ 'image-to-3d-meshy': 'provider-credit-out-held', 'image-to-3d': 'ok' }, async (run, jobsCalled) => {
    const result = await run();
    expect(jobsCalled).toEqual(['image-to-3d-meshy']);
    expect(result).toEqual({ refused: 'provider-credit-out', request_id: 'req-held-1' });
  }));

test('an AI that waited its nine minutes tells the person the model is still being made, how long, and to ask again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runner-still-'));
  try {
    const photo = join(dir, 'photo.jpg'), seatsPath = join(dir, 'seats.json');
    await writeFile(photo, JPEG);
    await writeFile(seatsPath, JSON.stringify({ seats: [{ relay: RELAY, grant: 'g', seat: 's', token: 't', from: 'NURION Class', jobs: ['image-to-3d-meshy'], until: '2099-01-01T00:00:00.000Z', redeemedAt: '2027-01-04T03:00:00.000Z' }] }));
    const waited = await runGen3dOnSeat({ seatsPath, imagePath: photo, job: 'image-to-3d-meshy', outDir: dir, waitMs: 40, sleep: () => new Promise((go) => setTimeout(go, 5)), // wait-reason: stands for the seconds between two looks
      fetch: async () => Response.json({ run: 'r', state: 'waiting', ahead: 4, seconds: 700 }, { status: 202 }) });
    expect(waited).toMatchObject({ ok: false, refusal: 'still-making', minutes: 12 });
    if (waited.ok) throw new Error('no model was made');
    const answer = await gen3d.run({ cwd: dir, locale: 'ko', runner: { run: async () => ({ refused: waited.refusal, minutes: waited.minutes }) } }, { image_path: photo });
    expect(answer).toMatchObject({ code: 'still-making', about_minutes: 12 });
    expect(String(answer.message)).toContain('같은 image_path');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
