// ATELIER-RELAY-SOCKET-40 — real loopback HTTP socket tests for serveGrantRelay, mid-download disconnect,
// slow-provider policy timeout, 41st-seat 409 refusal, zero listening sockets after stop, and 40-seat scene.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import rawPolicy from '../../../graphs/policies/compute-grant.yaml';
import atelierProduct from '../../../graphs/policies/atelier-product.yaml';
import { collectRefusalCodes } from '../../ux-sim/sim-world/desktop/atelier-code-refusal-locale.js';
import { ATTEMPT_DEVICES, createRelayLoad40World, SEAT_COUNT, summarizeLatency } from '../../ux-sim/sim-world/simkit/atelier-relay-load-40.js';
import {
  countOpenFds,
  evaluateRelaySocket40,
  loadRelaySocket40Policy,
  runRelaySocket40,
  WIN32_HANDLE_COUNT_TIMEOUT_MS,
  type RelaySocket40Result,
} from '../../ux-sim/sim-world/simkit/atelier-relay-socket-40.js';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { loadHiggsfieldPolicy } from '../higgsfield/auth.js';
import { downloadModel, redeemCode, runGen3dOnSeat, runOnSeat, type SeatEntry } from './client.js';
import { GrantFiles } from './files.js';
import { holdMicros, parseGrantPolicy } from './policy.js';
import { higgsfieldAdapter, meshyAdapter } from './providers.js';
import { makeGrantRelay, REFUSAL_TEXT, type GrantAuditRow } from './relay.js';
import { serveGrantRelay } from './relay-peer.js';
import { GrantStore } from './store.js';

const JOB_3D = 'image-to-3d-meshy';
const JOB_VIDEO = 'image-to-video-higgsfield';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const MEDIA_ORIGIN = 'https://media.test';

const policy = parseGrantPolicy(rawPolicy);
const higgsfieldPolicy = loadHiggsfieldPolicy();
const hold3d = holdMicros(policy.jobs[JOB_3D]!);
const holdVideo = holdMicros(policy.jobs[JOB_VIDEO]!);

const pendingPollBudgetMs = policy.jobs['image-to-3d']?.serverless?.pollMs ?? higgsfieldPolicy.pollIntervalMs;

async function waitForPendingZero(server: ReturnType<typeof serveGrantRelay>, maxMs = pendingPollBudgetMs): Promise<number> {
  const deadline = Date.now() + maxMs;
  while (server.pendingRequests > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return server.pendingRequests;
}

function canConnectTcp(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

test('compute-grant CLI serve command delegates to shared serveGrantRelay helper', () => {
  const cliSource = readFileSync(join(import.meta.dir, 'cli.ts'), 'utf8');
  expect(cliSource).toContain('serveGrantRelay');
  expect(cliSource).not.toMatch(/\bBun\.serve\s*\(/);
  expect(typeof serveGrantRelay).toBe('function');
});

test('41st device over real loopback socket gets 409 seats-full', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-socket-41st-'));
  const store = new GrantStore(join(root, 'grants.db'));
  const audit: GrantAuditRow[] = [];
  const grant = store.createGrant({
    label: 'NURION 40-seat Socket',
    provider: 'meshy',
    secretRef: 'MESHY_CLASS_API_KEY',
    budgetMicros: hold3d * 40,
    perSeatMicros: hold3d,
    expiresAt: '2099-01-01T00:00:00.000Z',
    allow: [JOB_3D],
    runsPerHour: policy.defaults.runsPerSeatPerHour,
    concurrent: policy.defaults.concurrentPerSeat,
  });
  const { code } = store.share(grant.id, 40, null);
  const relay = makeGrantRelay({
    store,
    policy: () => policy,
    adapters: {},
    keyFor: async () => null,
    peer: (req) => req.headers.get('x-eln-peer') || null,
    record: (row) => audit.push(row),
  });
  const server = serveGrantRelay({ relay, hostname: '127.0.0.1', port: 0, trustedProxies: [] });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  try {
    const statuses: number[] = [];
    const trackedFetch = async (url: string, init?: RequestInit) => {
      const res = await fetch(url, init);
      statuses.push(res.status);
      return res;
    };
    const results = await Promise.all(
      Array.from({ length: 41 }, (_, i) =>
        redeemCode(code, {
          relay: baseUrl,
          install: `socket-41st-device-${String(i + 1).padStart(4, '0')}`,
          name: `Seat ${i + 1}`,
          seatsPath: join(root, `seat-${i}`, 'seats.json'),
          fetch: trackedFetch,
        }),
      ),
    );
    const ok = results.filter((r) => r.ok);
    const refused = results.filter((r): r is Extract<typeof r, { ok: false }> => !r.ok);
    expect(ok).toHaveLength(40);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.code).toBe('seats-full');
    expect(refused[0]!.message).toBe(REFUSAL_TEXT['seats-full']);
    expect(statuses.filter((s) => s === 200)).toHaveLength(40);
    expect(statuses.filter((s) => s === 409)).toHaveLength(1);
    expect(await waitForPendingZero(server)).toBe(0);
  } finally {
    await server.stop(true);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('client disconnecting mid-download leaves zero pending requests and zero half files on the seat side', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-socket-mid-disconnect-'));
  const store = new GrantStore(join(root, 'grants.db'));
  const audit: GrantAuditRow[] = [];
  const largeGlb = Buffer.concat([
    Buffer.from('glTF\x02\x00\x00\x00'),
    Buffer.alloc(4 * 1024 * 1024, 0x41),
  ]);
  const mediaPayloads = new Map<string, Uint8Array>([
    [`${MEDIA_ORIGIN}/glb/meshy-disconnect-1.glb`, largeGlb],
  ]);
  const grant = store.createGrant({
    label: 'NURION Mid-Disconnect',
    provider: 'meshy',
    secretRef: 'MESHY_CLASS_API_KEY',
    budgetMicros: hold3d * 2,
    perSeatMicros: hold3d * 2,
    expiresAt: '2099-01-01T00:00:00.000Z',
    allow: [JOB_3D],
    runsPerHour: policy.defaults.runsPerSeatPerHour,
    concurrent: policy.defaults.concurrentPerSeat,
  });
  const { code } = store.share(grant.id, 2, null);
  const files = new GrantFiles(store.db, join(root, 'files'), () => policy.files, {
    fetch: async (url) => {
      const payload = mediaPayloads.get(url);
      return payload ? new Response(new Uint8Array(payload), { status: 200 }) : new Response(null, { status: 404 });
    },
  });
  const meshy = meshyAdapter({
    sleep: async () => {},
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (init.method === 'POST' && path === '/openapi/v1/image-to-3d') {
        return Response.json({ result: 'meshy-disconnect-1' });
      }
      return Response.json({
        id: 'meshy-disconnect-1',
        status: 'SUCCEEDED',
        model_urls: { glb: `${MEDIA_ORIGIN}/glb/meshy-disconnect-1.glb` },
      });
    },
  });
  const relay = makeGrantRelay({
    store,
    files,
    policy: () => policy,
    adapters: { meshy },
    keyFor: async () => 'synthetic-meshy-key',
    peer: (req) => req.headers.get('x-eln-peer') || null,
    record: (row) => audit.push(row),
  });
  const server = serveGrantRelay({ relay, hostname: '127.0.0.1', port: 0, trustedProxies: [] });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  try {
    const seatsPath = join(root, 'seat', 'seats.json');
    const outDir = join(root, 'seat', 'out');
    const photoPath = join(root, 'seat', 'photo.png');
    const redeemed = await redeemCode(code, {
      relay: baseUrl,
      install: 'socket-disconnect-device-0001',
      name: 'Disconnect Seat',
      seatsPath,
    });
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) throw new Error(redeemed.message);
    writeFileSync(photoPath, Buffer.from(PNG_B64, 'base64'));

    // 1. Run via runGen3dOnSeat where the file GET aborts mid-stream: seat must receive named refusal and leave 0 files.
    let fileGetSeen = false;
    const abortingFetch = async (url: string, init?: RequestInit) => {
      if (url.includes('/v1/grant/files/')) {
        fileGetSeen = true;
        const ac = new AbortController();
        const res = await fetch(url, { ...init, signal: ac.signal });
        const reader = res.body!.getReader();
        const firstChunk = await reader.read();
        expect(firstChunk.done).toBe(false);
        ac.abort();
        // Return a Response whose body aborts after first chunk to exercise client.ts downloadModel stream read failure.
        const brokenStream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (firstChunk.value) controller.enqueue(firstChunk.value);
            const next = await reader.read();
            if (next.done) controller.close();
            else controller.enqueue(next.value);
          },
        });
        return new Response(brokenStream, { status: res.status, headers: res.headers });
      }
      return fetch(url, init);
    };

    const abortedRun = await runGen3dOnSeat({
      seatsPath,
      imagePath: photoPath,
      job: JOB_3D,
      outDir,
      fetch: abortingFetch,
    });
    expect(fileGetSeen).toBe(true);
    expect(abortedRun.ok).toBe(false);
    if (!abortedRun.ok) expect(abortedRun.refusal).toBe('engine-unavailable');
    expect(existsSync(outDir) ? readdirSync(outDir) : []).toHaveLength(0);

    // 2. Raw TCP client disconnects mid-response on the kept file URL -> relay server pendingRequests returns to 0.
    const keptRow = store.db.query<{ run: string }, []>('SELECT run FROM compute_grant_files LIMIT 1').get();
    expect(keptRow).not.toBeNull();
    const seat = redeemed.seats[0]!;
    await new Promise<void>((resolve, reject) => {
      const sock = createConnection({ host: '127.0.0.1', port: server.port! });
      sock.once('connect', () => {
        sock.write(
          `GET /v1/grant/files/${keptRow!.run} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nAuthorization: Bearer ${seat.token}\r\n\r\n`,
        );
      });
      sock.once('data', (chunk) => {
        const receivedBytes = Buffer.byteLength(chunk);
        expect(receivedBytes).toBeGreaterThan(0);
        expect(receivedBytes).toBeLessThan(largeGlb.byteLength);
        sock.destroy();
        resolve();
      });
      sock.once('error', reject);
    });
    expect(await waitForPendingZero(server)).toBe(0);

    // 3. Subsequent intact downloadModel still succeeds with exact bytes after the mid-download disconnects.
    const intact = await downloadModel(`${baseUrl}/v1/grant/files/${keptRow!.run}`, seat);
    expect(intact.ok).toBe(true);
    if (intact.ok) expect(intact.bytes.equals(largeGlb)).toBe(true);
    expect(await waitForPendingZero(server)).toBe(0);
  } finally {
    await server.stop(true);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('slow fake provider beyond policy request timeout yields policy timeout refusal over socket, not a hung socket', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-socket-slow-provider-'));
  const store = new GrantStore(join(root, 'grants.db'));
  const audit: GrantAuditRow[] = [];
  const rawShortPolicy = structuredClone(rawPolicy) as Record<string, any>;
  rawShortPolicy.jobs[JOB_VIDEO] = { ...rawShortPolicy.jobs[JOB_VIDEO], max_seconds: 1 };
  const shortPolicy = parseGrantPolicy(rawShortPolicy);

  const grant = store.createGrant({
    label: 'NURION Slow Provider',
    provider: 'higgsfield',
    secretRef: 'HIGGSFIELD_CLASS_API_KEY',
    budgetMicros: holdVideo * 2,
    perSeatMicros: holdVideo * 2,
    expiresAt: '2099-01-01T00:00:00.000Z',
    allow: [JOB_VIDEO],
    runsPerHour: shortPolicy.defaults.runsPerSeatPerHour,
    concurrent: shortPolicy.defaults.concurrentPerSeat,
  });
  const { code } = store.share(grant.id, 1, null);
  const policyTimeoutMs = shortPolicy.jobs[JOB_VIDEO]!.maxSeconds * 1000;
  const providerHangMs = policyTimeoutMs * 10;
  let providerAborted = false;
  const slowHiggsfield = higgsfieldAdapter({
    fetch: (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('provider-should-have-aborted')), providerHangMs);
        const onAbort = () => {
          providerAborted = true;
          clearTimeout(timer);
          reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        if (init.signal?.aborted) onAbort();
        else init.signal?.addEventListener('abort', onAbort, { once: true });
      }),
  });
  const relay = makeGrantRelay({
    store,
    policy: () => shortPolicy,
    adapters: { higgsfield: slowHiggsfield },
    keyFor: async () => 'synthetic-higgsfield-key',
    peer: (req) => req.headers.get('x-eln-peer') || null,
    record: (row) => audit.push(row),
  });
  const server = serveGrantRelay({ relay, hostname: '127.0.0.1', port: 0, trustedProxies: [] });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  try {
    const redeemed = await redeemCode(code, {
      relay: baseUrl,
      install: 'socket-timeout-device-0001',
      name: 'Timeout Seat',
      seatsPath: join(root, 'seat', 'seats.json'),
    });
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) throw new Error(redeemed.message);
    const seat: SeatEntry = redeemed.seats[0]!;

    const started = performance.now();
    const res = await runOnSeat(seat, JOB_VIDEO, {
      image_b64: PNG_B64,
      prompt: 'slow camera pan',
      seconds: higgsfieldPolicy.video.defaultSeconds,
    });
    const elapsedMs = performance.now() - started;

    expect(providerAborted).toBe(true);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(502);
      expect(res.code).toBe('run-failed');
      expect(res.message).toBe('poll-timeout');
    }
    expect(elapsedMs).toBeLessThan(providerHangMs);
    expect(store.committed(grant.id)).toBe(0);
    expect(await waitForPendingZero(server)).toBe(0);
  } finally {
    await server.stop(true);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('server.stop leaves zero listening sockets on the bound port', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-socket-stop-'));
  const store = new GrantStore(join(root, 'grants.db'));
  const relay = makeGrantRelay({
    store,
    policy: () => policy,
    adapters: {},
    keyFor: async () => null,
    peer: (req) => req.headers.get('x-eln-peer') || null,
    record: () => {},
  });
  const server = serveGrantRelay({ relay, hostname: '127.0.0.1', port: 0, trustedProxies: [] });
  const port = server.port!;

  try {
    expect(await canConnectTcp('127.0.0.1', port)).toBe(true);
    const probe = await fetch(`http://127.0.0.1:${port}/v1/grant/me`);
    expect(probe.status).toBe(401);

    await server.stop(true);
    expect(server.pendingRequests).toBe(0);
    expect(await canConnectTcp('127.0.0.1', port)).toBe(false);
    let fetchThrew = false;
    try {
      await fetch(`http://127.0.0.1:${port}/v1/grant/me`);
    } catch {
      fetchThrew = true;
    }
    expect(fetchThrew).toBe(true);
  } finally {
    await server.stop(true);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('ATELIER-RELAY-SOCKET-40 scene passes over real loopback HTTP sockets with 40 concurrent seat clients', async () => {
  const result = await runRelaySocket40();
  expect(evaluateRelaySocket40(result)).toEqual({ ok: true });
  expect(result.redeemOk).toBe(40);
  expect(result.redeemRefused).toBe(1);
  expect(result.redeemRefusalStatus).toBe(409);
  expect(result.redeemRefusalCode).toBe('seats-full');
  expect(result.imageOk).toBe(40);
  expect(result.gen3dOk).toBe(40);
  expect(result.videoOk).toBe(40);
  expect(result.filesMatched).toBe(120);
  expect(result.socketErrors).toBe(0);
  expect(result.pendingRequestsBeforeStop).toBe(0);
  expect(result.pendingRequestsAfterStop).toBe(0);
  expect(result.listeningAfterStop).toBe(false);
  expect(result.fdVerdict).toBe('pass');
  expect(result.fdDeltaLimit).toBe(loadRelaySocket40Policy().maxFdDelta);
});

const socket40Policy = loadRelaySocket40Policy();

function makePassingSocket40Result(overrides: Partial<RelaySocket40Result> = {}): RelaySocket40Result {
  const latency = summarizeLatency([1]);
  const totalJobs = SEAT_COUNT * 3;
  return {
    seatsConfigured: SEAT_COUNT,
    devicesAttempted: ATTEMPT_DEVICES,
    redeemOk: SEAT_COUNT,
    redeemRefused: 1,
    redeemRefusalStatus: 409,
    redeemRefusalCode: 'seats-full',
    redeemRefusalMessage: REFUSAL_TEXT['seats-full'],
    seatsByGrant: { llm: SEAT_COUNT, meshy: SEAT_COUNT, higgsfield: SEAT_COUNT },
    imageOk: SEAT_COUNT,
    gen3dOk: SEAT_COUNT,
    videoOk: SEAT_COUNT,
    totalRuns: totalJobs,
    imageFilesMatched: SEAT_COUNT,
    glbFilesMatched: SEAT_COUNT,
    mp4FilesMatched: SEAT_COUNT,
    filesMatched: totalJobs,
    httpStatusesUnexpected: 0,
    socketErrors: 0,
    pendingRequestsBeforeStop: 0,
    pendingRequestsAfterStop: 0,
    listeningAfterStop: false,
    fdBefore: 10,
    fdAfterStop: 10,
    fdDelta: 0,
    secretFree: true,
    latencyByKindMs: { redeem: latency, run: latency, file: latency },
    ...overrides,
  };
}

test('evaluateRelaySocket40 M1 ①: fdDelta within policy max_fd_delta passes', () => {
  const limit = socket40Policy.maxFdDelta;
  const outcome = evaluateRelaySocket40(
    makePassingSocket40Result({ fdBefore: 10, fdAfterStop: 10 + limit, fdDelta: limit }),
  );
  expect(outcome).toEqual({ ok: true });
});

test('evaluateRelaySocket40 M1 ②: fdDelta above policy max_fd_delta fails with fd-leak', () => {
  const limit = socket40Policy.maxFdDelta;
  const over = limit + 1;
  const outcome = evaluateRelaySocket40(
    makePassingSocket40Result({ fdBefore: 10, fdAfterStop: 10 + over, fdDelta: over }),
  );
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(outcome.reason).toBe('fd-leak');
    expect(outcome.diff).toContain(`fd-leak: delta=${over} limit=${limit}`);
  }
});

test('evaluateRelaySocket40 M1 ③: null fdBefore/fdAfterStop is unmeasured and not pass', () => {
  const outcome = evaluateRelaySocket40(
    makePassingSocket40Result({ fdBefore: null, fdAfterStop: null, fdDelta: null }),
  );
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(outcome.reason).toBe('unmeasured');
    expect(outcome.diff).toContain('fd-unmeasured');
  }
});

test('S1: scene policy seeds match contract proof_budget.seeds (3) and runSimKit passes on those 3 seeds', async () => {
  const contract = parseYaml(
    readFileSync(new URL('../../../docs/goals/ATELIER-RELAY-SOCKET-40.contract.yaml', import.meta.url), 'utf8'),
  ) as { proof_budget: { seeds: number } };
  expect(socket40Policy.seeds).toHaveLength(contract.proof_budget.seeds);
  expect(socket40Policy.seeds).toEqual([1, 2, 3]);

  const parent = mkdtempSync(join(tmpdir(), 'relay-socket-simkit-seeds-'));
  try {
    const res = await runSimKit({
      ref: 'simkit/ATELIER-RELAY-SOCKET-40',
      seeds: socket40Policy.seeds,
      isolate: 'inline',
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(res.receipt.verdict).toBe('green');
    expect(res.receipt.seeds).toEqual([1, 2, 3]);
    expect(res.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
    expect(res.receipt.totals.metrics.fdDeltaLimit).toBeUndefined();
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);

test('M1 live injection: real runRelaySocket40 detects an injected OS fd leak via countOpenFds and passes without injection', async () => {
  const limit = socket40Policy.maxFdDelta;
  const leakCount = limit + 4;
  const leakDir = mkdtempSync(join(tmpdir(), 'relay-socket-fd-leak-'));
  const openedFds: number[] = [];
  const closeOpenedFds = () => {
    while (openedFds.length > 0) {
      const fd = openedFds.pop()!;
      try {
        closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  };

  const baselineBefore = countOpenFds();
  expect(baselineBefore).not.toBeNull();

  try {
    const leakedResult = await runRelaySocket40({
      beforeFdAfterStop: () => {
        for (let i = 0; i < leakCount; i++) {
          openedFds.push(openSync(join(leakDir, `leaked-${i}.tmp`), 'w'));
        }
        return closeOpenedFds;
      },
    });
    expect(openedFds).toHaveLength(0);
    expect(leakedResult.fdBefore).not.toBeNull();
    expect(leakedResult.fdAfterStop).not.toBeNull();
    expect(leakedResult.fdDelta).not.toBeNull();
    expect(leakedResult.fdDelta!).toBeGreaterThan(limit);
    expect(leakedResult.fdVerdict).toBe('fd-leak');

    const leakedOutcome = evaluateRelaySocket40(leakedResult, limit);
    expect(leakedOutcome.ok).toBe(false);
    if (!leakedOutcome.ok) {
      expect(leakedOutcome.reason).toBe('fd-leak');
      expect(leakedOutcome.diff).toContain(`fd-leak: delta=${leakedResult.fdDelta} limit=${limit}`);
    }

    const controlResult = await runRelaySocket40();
    expect(controlResult.fdVerdict).toBe('pass');
    expect(evaluateRelaySocket40(controlResult, limit)).toEqual({ ok: true });

    const baselineAfter = countOpenFds();
    expect(baselineAfter).not.toBeNull();
    expect(baselineAfter! - baselineBefore!).toBeLessThanOrEqual(limit);
  } finally {
    closeOpenedFds();
    rmSync(leakDir, { recursive: true, force: true });
  }
}, 30_000);

test('S3-preserve: createRelayLoad40World failure keeps pre-existing grants.db bytes intact and removes only newly created files', () => {
  const existingRoot = mkdtempSync(join(tmpdir(), 'relay-load-existing-db-'));
  const sentinelRoot = mkdtempSync(join(tmpdir(), 'relay-load-sentinel-db-'));
  const freshRoot = mkdtempSync(join(tmpdir(), 'relay-load-fresh-db-'));
  try {
    const existingDbPath = join(existingRoot, 'grants.db');
    const preStore = new GrantStore(existingDbPath);
    preStore.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    preStore.close();
    rmSync(`${existingDbPath}-wal`, { force: true });
    rmSync(`${existingDbPath}-shm`, { force: true });
    const beforeBytes = readFileSync(existingDbPath);
    expect(existsSync(`${existingDbPath}-wal`)).toBe(false);
    expect(existsSync(`${existingDbPath}-shm`)).toBe(false);

    expect(() =>
      createRelayLoad40World({
        root: existingRoot,
        random: () => {
          throw new Error('injected createRelayLoad40World init failure');
        },
      }),
    ).toThrow('injected createRelayLoad40World init failure');

    expect(existsSync(existingDbPath)).toBe(true);
    expect(readFileSync(existingDbPath).equals(beforeBytes)).toBe(true);
    expect(existsSync(`${existingDbPath}-wal`)).toBe(false);
    expect(existsSync(`${existingDbPath}-shm`)).toBe(false);
    expect(readdirSync(existingRoot)).toEqual(['grants.db']);

    const sentinelDbPath = join(sentinelRoot, 'grants.db');
    const sentinelBytes = Buffer.from('pre-existing-grants-db-sentinel-bytes');
    writeFileSync(sentinelDbPath, sentinelBytes);
    expect(() => createRelayLoad40World({ root: sentinelRoot })).toThrow();
    expect(existsSync(sentinelDbPath)).toBe(true);
    expect(readFileSync(sentinelDbPath).equals(sentinelBytes)).toBe(true);
    expect(readdirSync(sentinelRoot)).toEqual(['grants.db']);

    expect(() =>
      createRelayLoad40World({
        root: freshRoot,
        random: () => {
          throw new Error('injected createRelayLoad40World init failure');
        },
      }),
    ).toThrow('injected createRelayLoad40World init failure');
    expect(readdirSync(freshRoot)).toEqual([]);
  } finally {
    rmSync(existingRoot, { recursive: true, force: true });
    rmSync(sentinelRoot, { recursive: true, force: true });
    rmSync(freshRoot, { recursive: true, force: true });
  }
});

test('S3: injected shared LOAD40 world creation failure cleans up temporary DB and temporary root', async () => {
  let createdRoot = '';
  let dbPath = '';
  await expect(
    runRelaySocket40({
      createWorld: (worldOpts) => {
        createdRoot = worldOpts.root;
        dbPath = join(worldOpts.root, 'grants.db');
        const store = new GrantStore(dbPath);
        store.close();
        throw new Error('injected createRelayLoad40World failure');
      },
    }),
  ).rejects.toThrow('injected createRelayLoad40World failure');
  expect(createdRoot).not.toBe('');
  expect(existsSync(dbPath)).toBe(false);
  expect(existsSync(createdRoot)).toBe(false);
});

test('countOpenFds on win32 queries PowerShell HandleCount for current pid with timeout and returns null (unmeasured) on failure', async () => {
  const calls: Array<{ file: string; args: readonly string[]; timeout: number }> = [];
  const winCount = countOpenFds({
    platform: 'win32',
    pid: 4242,
    env: {},
    execFileSync: (file, args, options) => {
      calls.push({ file, args, timeout: options.timeout });
      return '312\r\n';
    },
    readdirSync: () => {
      throw new Error('POSIX fd dir unavailable on win32');
    },
  });
  expect(calls).toEqual([
    {
      file: String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
      args: ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id 4242).HandleCount'],
      timeout: WIN32_HANDLE_COUNT_TIMEOUT_MS,
    },
  ]);
  expect(winCount).toBe(312);

  const failedThrow = countOpenFds({
    platform: 'win32',
    pid: 4242,
    execFileSync: () => {
      throw new Error('powershell failed');
    },
  });
  expect(failedThrow).toBeNull();

  const failedParse = countOpenFds({
    platform: 'win32',
    pid: 4242,
    execFileSync: () => 'not-a-number\r\n',
  });
  expect(failedParse).toBeNull();

  const unmeasuredRun = await runRelaySocket40({
    countFds: () => countOpenFds({
      platform: 'win32',
      pid: 4242,
      execFileSync: () => {
        throw new Error('powershell unavailable');
      },
    }),
  });
  expect(unmeasuredRun.fdBefore).toBeNull();
  expect(unmeasuredRun.fdAfterStop).toBeNull();
  expect(unmeasuredRun.fdDelta).toBeNull();
  expect(unmeasuredRun.fdVerdict).toBe('unmeasured');
  const unmeasuredOutcome = evaluateRelaySocket40(unmeasuredRun);
  expect(unmeasuredOutcome.ok).toBe(false);
  if (!unmeasuredOutcome.ok) {
    expect(unmeasuredOutcome.reason).toBe('unmeasured');
    expect(unmeasuredOutcome.diff).toContain('fd-unmeasured');
  }
});

test('S1: countOpenFds win32 aborts a hung command past timeout and returns null (unmeasured)', () => {
  let seenTimeout = 0;
  const started = performance.now();
  const timedOut = countOpenFds({
    platform: 'win32',
    pid: 4242,
    timeoutMs: 100,
    execFileSync: (_file, _args, options) => {
      seenTimeout = options.timeout;
      return execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], options);
    },
  });
  const elapsedMs = performance.now() - started;
  expect(seenTimeout).toBe(100);
  expect(timedOut).toBeNull();
  expect(elapsedMs).toBeLessThan(WIN32_HANDLE_COUNT_TIMEOUT_MS);
});

test('exported refusal code constants match atelier-product policy ko/en refusal keys exactly', () => {
  const refusals = (atelierProduct.code_entry as unknown as { refusals: Record<'en' | 'ko', Record<string, string>> }).refusals;
  const koKeys = Object.keys(refusals.ko).sort();
  const enKeys = Object.keys(refusals.en).sort();
  const exportedCodes = collectRefusalCodes();
  expect(koKeys).toEqual(exportedCodes);
  expect(enKeys).toEqual(exportedCodes);
  for (const code of exportedCodes) {
    expect(refusals.ko[code]?.trim().length).toBeGreaterThan(0);
    expect(refusals.en[code]?.trim().length).toBeGreaterThan(0);
  }
});

test('countOpenFds on win32 calls PowerShell by its SystemRoot path so a session without it on PATH still measures (elangram ssh: bare name = ENOENT)', () => {
  const files: string[] = [];
  const count = countOpenFds({
    platform: 'win32',
    pid: 4242,
    env: { SystemRoot: 'C:\\WINDOWS' },
    execFileSync: (file) => { files.push(file); return '252\r\n'; },
  });
  expect(files).toEqual(['C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe']);
  expect(count).toBe(252);
});
