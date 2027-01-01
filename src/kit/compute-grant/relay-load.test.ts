import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import rawPolicy from '../../../graphs/policies/compute-grant.yaml';
import { evaluateRelayLoad40, percentile, runRelayLoad40 } from '../../ux-sim/sim-world/simkit/atelier-relay-load-40.js';
import { loadHiggsfieldPolicy } from '../higgsfield/auth.js';
import { ClassBundles } from './class-bundle.js';
import { runOnSeat, type SeatEntry } from './client.js';
import { GrantFiles } from './files.js';
import { LlmKeyError, type LlmKeysClient, type ProviderKeyInfo } from './llm-keys.js';
import { makeLlmRelay } from './llm-relay.js';
import { holdMicros, parseGrantPolicy } from './policy.js';
import { higgsfieldAdapter, type GrantProviderAdapter } from './providers.js';
import { makeGrantRelay, REFUSAL_TEXT, type GrantAuditRow } from './relay.js';
import { GrantStore } from './store.js';

const RELAY_ORIGIN = 'https://relay.test';
const JOB_3D = 'image-to-3d-meshy';
const JOB_VIDEO = 'image-to-video-higgsfield';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

const policy = parseGrantPolicy(rawPolicy);
const higgsfieldPolicy = loadHiggsfieldPolicy();
const hold3d = holdMicros(policy.jobs[JOB_3D]!);
const holdVideo = holdMicros(policy.jobs[JOB_VIDEO]!);

function makeSeatEntry(grantId: string, seatId: string, token: string, jobs: string[]): SeatEntry {
  return {
    relay: RELAY_ORIGIN,
    grant: grantId,
    seat: seatId,
    token,
    from: 'NURION Class',
    jobs,
    until: '2099-01-01T00:00:00.000Z',
    redeemedAt: '2026-12-15T00:00:00.000Z',
  };
}

test('budget exactly at the edge with 40 concurrent holds commits at most the budget and refuses the rest with budget-exhausted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-load-budget-'));
  const store = new GrantStore(join(root, 'grants.db'));
  const audit: GrantAuditRow[] = [];
  let providerCalls = 0;
  try {
    const allowedRuns = 10;
    const budgetMicros = hold3d * allowedRuns;
    const grant = store.createGrant({
      label: 'NURION Budget Edge',
      provider: 'meshy',
      secretRef: 'MESHY_CLASS_API_KEY',
      budgetMicros,
      perSeatMicros: hold3d,
      expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [JOB_3D],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });
    const adapter: GrantProviderAdapter = {
      id: 'meshy',
      async run() {
        providerCalls++;
        await new Promise((resolve) => setTimeout(resolve, 2));
        return { ok: true, output: { taskId: `task-${providerCalls}`, format: 'glb' }, seconds: 0.01, costMicros: hold3d };
      },
    };
    const relay = makeGrantRelay({
      store,
      policy: () => policy,
      adapters: { meshy: adapter },
      keyFor: async () => 'synthetic-meshy-key',
      peer: () => '203.0.113.40',
      record: (row) => audit.push(row),
    });
    const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
    const { code } = store.share(grant.id, 40, null);
    const seats: SeatEntry[] = [];
    for (let i = 0; i < 40; i++) {
      const r = store.redeem(code, `install-budget-${String(i).padStart(4, '0')}`, `Student ${i}`);
      if (!r.ok) throw new Error(r.refusal);
      seats.push(makeSeatEntry(grant.id, r.seat.id, r.token, [JOB_3D]));
    }

    const latencies: number[] = [];
    const results = await Promise.all(
      seats.map(async (seat) => {
        const started = performance.now();
        const res = await runOnSeat(seat, JOB_3D, { image_b64: PNG_B64 }, fetchRelay);
        latencies.push(performance.now() - started);
        return res;
      }),
    );

    const okCount = results.filter((r) => r.ok).length;
    const refused = results.filter((r): r is Extract<typeof r, { ok: false }> => !r.ok);
    expect(okCount).toBe(allowedRuns);
    expect(refused).toHaveLength(40 - allowedRuns);
    expect(refused.every((r) => r.code === 'budget-exhausted' && r.status === 402)).toBe(true);
    expect(store.committed(grant.id)).toBe(budgetMicros);
    expect(store.committed(grant.id)).toBeLessThanOrEqual(grant.budget_micros);
    expect(providerCalls).toBe(allowedRuns);
    expect(audit.filter((row) => row.event === 'run')).toHaveLength(40);
    expect(Number.isFinite(percentile(latencies, 95))).toBe(true);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('second video on one seat is refused seat-cap-reached and two concurrent runs on one seat refuse the second with busy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-load-caps-'));
  const store = new GrantStore(join(root, 'grants.db'));
  const audit: GrantAuditRow[] = [];
  try {
    const videoGrant = store.createGrant({
      label: 'NURION Video Cap',
      provider: 'higgsfield',
      secretRef: 'HIGGSFIELD_CLASS_API_KEY',
      budgetMicros: holdVideo * 4,
      perSeatMicros: holdVideo * 2,
      expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [JOB_VIDEO],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });
    const d3Grant = store.createGrant({
      label: 'NURION Concurrency',
      provider: 'meshy',
      secretRef: 'MESHY_CLASS_API_KEY',
      budgetMicros: hold3d * 4,
      perSeatMicros: hold3d * 2,
      expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [JOB_3D],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });

    const firstEntered = Promise.withResolvers<void>();
    const firstRelease = Promise.withResolvers<void>();
    let meshyCalls = 0;
    let videoCalls = 0;

    const relay = makeGrantRelay({
      store,
      policy: () => policy,
      adapters: {
        meshy: {
          id: 'meshy',
          async run() {
            meshyCalls++;
            firstEntered.resolve();
            await firstRelease.promise;
            return { ok: true, output: { taskId: 'meshy-1', format: 'glb' }, seconds: 0.01, costMicros: hold3d };
          },
        },
        higgsfield: {
          id: 'higgsfield',
          async run() {
            videoCalls++;
            return { ok: true, output: { requestId: 'vid-1', format: 'mp4' }, seconds: 0.01, costMicros: holdVideo };
          },
        },
      },
      keyFor: async () => 'synthetic-key',
      peer: () => '203.0.113.40',
      record: (row) => audit.push(row),
    });
    const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));

    // Second video on one seat -> seat-cap-reached (max_runs_per_seat: 1)
    const videoSeatRow = store.redeem(store.share(videoGrant.id, 1, null).code, 'install-video-0001', 'Student V');
    if (!videoSeatRow.ok) throw new Error(videoSeatRow.refusal);
    const videoSeat = makeSeatEntry(videoGrant.id, videoSeatRow.seat.id, videoSeatRow.token, [JOB_VIDEO]);

    const v1 = await runOnSeat(videoSeat, JOB_VIDEO, { image_b64: PNG_B64, prompt: 'pan', seconds: higgsfieldPolicy.seatVideo.defaultSeconds }, fetchRelay);
    const v2 = await runOnSeat(videoSeat, JOB_VIDEO, { image_b64: PNG_B64, prompt: 'pan 2', seconds: higgsfieldPolicy.seatVideo.defaultSeconds }, fetchRelay);
    expect(v1.ok).toBe(true);
    expect(v2).toMatchObject({ ok: false, status: 402, code: 'seat-cap-reached' });
    expect(videoCalls).toBe(1);
    expect(store.committed(videoGrant.id)).toBe(holdVideo);

    // Two concurrent runs on one seat -> second refused busy (concurrent_per_seat: 1)
    const d3SeatRow = store.redeem(store.share(d3Grant.id, 1, null).code, 'install-3d-0001', 'Student 3D');
    if (!d3SeatRow.ok) throw new Error(d3SeatRow.refusal);
    const d3Seat = makeSeatEntry(d3Grant.id, d3SeatRow.seat.id, d3SeatRow.token, [JOB_3D]);

    const firstPromise = runOnSeat(d3Seat, JOB_3D, { image_b64: PNG_B64 }, fetchRelay);
    await firstEntered.promise;
    const secondResult = await runOnSeat(d3Seat, JOB_3D, { image_b64: PNG_B64 }, fetchRelay);
    firstRelease.resolve();
    const firstResult = await firstPromise;

    expect(firstResult.ok).toBe(true);
    expect(secondResult).toMatchObject({ ok: false, status: 429, code: 'busy' });
    expect(meshyCalls).toBe(1);
    expect(store.committed(d3Grant.id)).toBe(hold3d);
    expect(audit.filter((row) => row.event === 'run')).toHaveLength(4);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('provider 429 reaches the client as rate-limited and client retry succeeds without double charge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-load-429-'));
  const store = new GrantStore(join(root, 'grants.db'));
  const audit: GrantAuditRow[] = [];
  let submitAttempts = 0;
  try {
    const grant = store.createGrant({
      label: 'NURION 429 Retry',
      provider: 'higgsfield',
      secretRef: 'HIGGSFIELD_CLASS_API_KEY',
      budgetMicros: holdVideo * 2,
      perSeatMicros: holdVideo * 2,
      expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [JOB_VIDEO],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });
    const statusPath = `${higgsfieldPolicy.statusPrefix}retry-ok${higgsfieldPolicy.statusSuffix}`;
    const adapter = higgsfieldAdapter({
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path === higgsfieldPolicy.uploadPath) {
          return Response.json({ upload_url: 'https://media.test/upload', public_url: 'https://media.test/photo' });
        }
        if (path === '/upload') return new Response(null, { status: 200 });
        if (path === higgsfieldPolicy.seatVideo.path) {
          submitAttempts++;
          if (submitAttempts === 1) return Response.json({ error: 'too many requests' }, { status: 429 });
          return Response.json({
            status: 'queued',
            request_id: 'retry-ok',
            status_url: new URL(statusPath, higgsfieldPolicy.apiBase).href,
          });
        }
        if (path === statusPath) return Response.json({ status: 'completed', video: { url: 'https://media.test/retry.mp4' } });
        return new Response(null, { status: 404 });
      },
    });
    const files = new GrantFiles(store.db, join(root, 'files'), () => policy.files, {
      fetch: async () => new Response('mp4-retry-bytes', { status: 200 }),
    });
    const relay = makeGrantRelay({
      store,
      files,
      policy: () => policy,
      adapters: { higgsfield: adapter },
      keyFor: async () => 'synthetic-higgsfield-key',
      peer: () => '203.0.113.40',
      record: (row) => audit.push(row),
    });
    const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
    const redeemed = store.redeem(store.share(grant.id, 1, null).code, 'install-429-0001', 'Student 429');
    if (!redeemed.ok) throw new Error(redeemed.refusal);
    const seat = makeSeatEntry(grant.id, redeemed.seat.id, redeemed.token, [JOB_VIDEO]);
    const input = { image_b64: PNG_B64, prompt: 'slow pan', seconds: higgsfieldPolicy.seatVideo.defaultSeconds };

    const first = await runOnSeat(seat, JOB_VIDEO, input, fetchRelay);
    expect(first).toMatchObject({ ok: false, status: 429, code: 'rate-limited' });
    expect(store.committed(grant.id)).toBe(0);

    const retry = await runOnSeat(seat, JOB_VIDEO, input, fetchRelay);
    expect(retry.ok).toBe(true);
    expect(store.committed(grant.id)).toBe(holdVideo);
    expect(store.runs(grant.id).filter((r) => r.cost > 0)).toHaveLength(1);

    // The successful retry consumes the 1-video per-seat cap; a third attempt is refused seat-cap-reached.
    const third = await runOnSeat(seat, JOB_VIDEO, input, fetchRelay);
    expect(third).toMatchObject({ ok: false, status: 402, code: 'seat-cap-reached' });
    expect(audit.filter((row) => row.event === 'run')).toHaveLength(3);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('40-seat full class race: concurrent redeem, cross-seat file isolation, audit rows equal runs, zero overspend and p95 measurement', async () => {
  const result = await runRelayLoad40({ jitterMs: 2 });
  expect(result.redeemOk).toBe(40);
  expect(result.redeemRefused).toBe(1);
  expect(result.redeemRefusalCode).toBe('seats-full');
  expect(result.redeemRefusalMessage).toBe(REFUSAL_TEXT['seats-full']);
  expect(result.seatsByGrant).toEqual({ llm: 40, meshy: 40, higgsfield: 40 });
  expect(result.imageOk).toBe(40);
  expect(result.gen3dOk).toBe(41);
  expect(result.videoOk).toBe(40);
  expect(result.overspendMicros).toBe(0);
  expect(result.committedMicros.meshy).toBe(result.budgetMicros.meshy);
  expect(result.committedMicros.higgsfield).toBe(40 * holdVideo);
  expect(result.rateLimitedRetriesOk).toBe(1);
  expect(result.doubleChargeCount).toBe(0);
  expect(result.refusalsByCode).toEqual({
    'seats-full': 1,
    busy: 1,
    'rate-limited': 1,
    'seat-cap-reached': 1,
    'budget-exhausted': 1,
  });
  expect(result.runAuditRows).toBe(result.totalRunRequests);
  expect(result.llmAuditRows).toBe(40);
  expect(result.ownFilesOk).toBe(80);
  expect(result.crossSeatRefused).toBe(80);
  expect(result.crossSeatLeaked).toBe(0);
  expect(result.secretFree).toBe(true);
  // Informational p95 measurement separated by call kind (no ceiling ratchet because policy has no relay p95 bound).
  expect(result.busyProbeFailure).toBeNull();
  expect(result.runLatencyMs.samples).toBe(result.totalRunRequests + result.llmAuditRows);
  expect(result.latencyByKindMs.run).toEqual(result.runLatencyMs);
  expect(result.latencyByKindMs.redeem.samples).toBe(result.devicesAttempted);
  expect(result.latencyByKindMs.file.samples).toBe(result.ownFilesOk + result.crossSeatRefused + result.crossSeatLeaked);
  expect(result.runP95Ms).toBe(result.runLatencyMs.p95);
  expect(Number.isFinite(result.runLatencyMs.p95) && result.runLatencyMs.p95 >= 0).toBe(true);
  expect(evaluateRelayLoad40(result)).toEqual({ ok: true });
});

test('r2 edge 1: failed first key issuance (llm.prepare / issueSeatKey) in bundle redeem leaks zero synchronously reserved seats', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-load-bundle-leak-'));
  const store = new GrantStore(join(root, 'grants.db'));
  try {
    const relaySpec = policy.llmKeys['openrouter-relay']!;
    const keySpec = policy.llmKeys.openrouter!;
    const expiresAt = '2099-01-01T00:00:00.000Z';
    const bundles = new ClassBundles(store);

    // 1a. llm.prepare throws mid-bundle redeem: every synchronously reserved member seat (primary + meshy + higgsfield) must roll back (0 leaks).
    const relayPrimary = store.createGrant({
      label: 'NURION Throw Bundle',
      provider: 'openrouter-relay',
      secretRef: relaySpec.managementSecret,
      budgetMicros: relaySpec.maxPerSeatMicros,
      perSeatMicros: relaySpec.maxPerSeatMicros,
      expiresAt,
      allow: [],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
      keyPrefix: relaySpec.keyNamePrefix,
      workspace: relaySpec.workspace,
    });
    const throwCode = bundles.share(
      relayPrimary,
      1,
      [
        { provider: 'meshy', secretRef: 'MESHY_CLASS_API_KEY', allow: [JOB_3D], perSeatMicros: hold3d },
        { provider: 'higgsfield', secretRef: 'HIGGSFIELD_CLASS_API_KEY', allow: [JOB_VIDEO], perSeatMicros: holdVideo },
      ],
      policy.defaults,
    );
    const [throwMeshy, throwVideo] = bundles.members(throwCode);
    const throwingLlm = {
      ...makeLlmRelay({
        store,
        policy: () => policy,
        llmKeysFor: async () => null,
        record() {},
      }),
      async prepare(): Promise<{ ok: true } | { ok: false; code: string }> {
        throw new Error('injected llm.prepare crash');
      },
    };
    const throwingRelay = makeGrantRelay({
      store,
      llm: throwingLlm,
      policy: () => policy,
      adapters: {},
      keyFor: async () => null,
      peer: () => '203.0.113.41',
      record() {},
    });

    await expect(
      throwingRelay.handle(
        new Request(`${RELAY_ORIGIN}/v1/grant/redeem`, {
          method: 'POST',
          body: JSON.stringify({ code: throwCode, install: 'install-crash-0001', name: 'Crash Student' }),
        }),
      ),
    ).rejects.toThrow(/injected llm\.prepare crash/);

    expect(store.seats(relayPrimary.id)).toHaveLength(0);
    expect(store.seats(throwMeshy!.grant_id)).toHaveLength(0);
    expect(store.seats(throwVideo!.grant_id)).toHaveLength(0);

    // 1b. issueSeatKey definitive provider error: primary seat is dropped (0 leaks on primary), sibling credit seats are delivered (0 orphans).
    const keyPrimary = store.createGrant({
      label: 'NURION Key Fail Bundle',
      provider: 'openrouter',
      secretRef: keySpec.managementSecret,
      budgetMicros: keySpec.maxPerSeatMicros,
      perSeatMicros: keySpec.maxPerSeatMicros,
      expiresAt,
      allow: [],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
      keyPrefix: keySpec.keyNamePrefix,
      workspace: keySpec.workspace,
    });
    const keyFailCode = bundles.share(
      keyPrimary,
      1,
      [
        { provider: 'meshy', secretRef: 'MESHY_CLASS_API_KEY', allow: [JOB_3D], perSeatMicros: hold3d },
        { provider: 'higgsfield', secretRef: 'HIGGSFIELD_CLASS_API_KEY', allow: [JOB_VIDEO], perSeatMicros: holdVideo },
      ],
      policy.defaults,
    );
    const [keyMeshy, keyVideo] = bundles.members(keyFailCode);
    const minted = new Map<string, ProviderKeyInfo>();
    let failCreate = true;
    const keysClient: LlmKeysClient = {
      async create(k) {
        if (failCreate) throw new LlmKeyError('provider 400: synthetic rejected key mint', true);
        const hash = `synthetic-key-${minted.size + 1}`;
        minted.set(hash, { ...k, hash, disabled: false, usageUsd: 0 });
        return { hash, key: `sk-or-synthetic-${minted.size}` };
      },
      async list() { return [...minted.values()]; },
      async get(hash) { return minted.get(hash) ?? null; },
      async disable(hash) { const row = minted.get(hash); if (row) row.disabled = true; },
      async enable(hash) { const row = minted.get(hash); if (row) row.disabled = false; },
    };
    const keyRelay = makeGrantRelay({
      store,
      policy: () => policy,
      adapters: {},
      keyFor: async () => null,
      llmKeysFor: async () => keysClient,
      peer: () => '203.0.113.42',
      record() {},
    });

    const redeemKey = 'egr_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const partialRes = await keyRelay.handle(
      new Request(`${RELAY_ORIGIN}/v1/grant/redeem`, {
        method: 'POST',
        body: JSON.stringify({ code: keyFailCode, install: 'install-keyfail-0001', name: 'Student K', redeemKey }),
      }),
    );
    const partialBody = await partialRes.json() as { seats?: Array<{ grant: string }>; missing?: Array<{ provider: string; code: string }> };
    expect(partialRes.status).toBe(200);
    expect(partialBody.missing).toEqual([expect.objectContaining({ provider: 'openrouter', code: 'key-issue-failed' })]);
    expect(partialBody.seats).toHaveLength(2);
    // Primary seat was released immediately (0 seats on primary); delivered sibling credit seats match stored seats (0 orphans).
    expect(store.seats(keyPrimary.id)).toHaveLength(0);
    expect(store.seats(keyMeshy!.grant_id)).toHaveLength(1);
    expect(store.seats(keyVideo!.grant_id)).toHaveLength(1);

    // Once key minting recovers, retrying with the same redeemKey takes the free primary seat and reuses the credit seats without duplication.
    failCreate = false;
    const retryRes = await keyRelay.handle(
      new Request(`${RELAY_ORIGIN}/v1/grant/redeem`, {
        method: 'POST',
        body: JSON.stringify({ code: keyFailCode, install: 'install-keyfail-0001', name: 'Student K', redeemKey }),
      }),
    );
    const retryBody = await retryRes.json() as { seats?: Array<{ grant: string }>; missing?: Array<{ provider: string; code: string }> };
    expect(retryRes.status).toBe(200);
    expect(retryBody.seats).toHaveLength(3);
    expect(retryBody.missing).toEqual([]);
    expect(store.seats(keyPrimary.id)).toHaveLength(1);
    expect(store.seats(keyMeshy!.grant_id)).toHaveLength(1);
    expect(store.seats(keyVideo!.grant_id)).toHaveLength(1);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('r2 edge 2: status-poll 429 after provider accepted the job never triggers a retry double charge (committed stays 1x)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-load-status-429-'));
  const store = new GrantStore(join(root, 'grants.db'));
  const audit: GrantAuditRow[] = [];
  let submitCount = 0;
  try {
    const grant = store.createGrant({
      label: 'NURION Status 429',
      provider: 'meshy',
      secretRef: 'MESHY_CLASS_API_KEY',
      budgetMicros: hold3d * 2,
      perSeatMicros: hold3d * 2,
      expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [JOB_3D],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });
    const adapter: GrantProviderAdapter = {
      id: 'meshy',
      async run() {
        submitCount++;
        if (submitCount === 1) {
          // Provider accepted and billed the task, then status polling returned HTTP 429.
          return { ok: false, output: { taskId: 'accepted-task-1' }, seconds: 0.05, costMicros: hold3d, detail: 'rate-limited' };
        }
        return { ok: true, output: { taskId: `accepted-task-${submitCount}`, format: 'glb' }, seconds: 0.05, costMicros: hold3d };
      },
    };
    const relay = makeGrantRelay({
      store,
      policy: () => policy,
      adapters: { meshy: adapter },
      keyFor: async () => 'synthetic-meshy-key',
      peer: () => '203.0.113.43',
      record: (row) => audit.push(row),
    });
    const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
    const redeemed = store.redeem(store.share(grant.id, 1, null).code, 'install-s429-0001', 'Student S429');
    if (!redeemed.ok) throw new Error(redeemed.refusal);
    const seat = makeSeatEntry(grant.id, redeemed.seat.id, redeemed.token, [JOB_3D]);

    const first = await runOnSeat(seat, JOB_3D, { image_b64: PNG_B64 }, fetchRelay);
    // Because the accepted run already settled non-zero cost, relay must NOT emit retryable 429 rate-limited.
    if (!first.ok && first.status === 429 && first.code === 'rate-limited') {
      await runOnSeat(seat, JOB_3D, { image_b64: PNG_B64 }, fetchRelay);
    }

    expect(first).toMatchObject({ ok: false, status: 502, code: 'run-failed' });
    expect(submitCount).toBe(1);
    expect(store.committed(grant.id)).toBe(hold3d);
    expect(audit.filter((row) => row.event === 'run')).toHaveLength(1);
    expect(audit[0]?.code).not.toBe('rate-limited');
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('r2 edge 3: when all 3D requests are refused before entering provider, busyEntered finishes in finite time with a failure reason instead of hanging', async () => {
  const started = performance.now();
  const result = await runRelayLoad40({
    jitterMs: 0,
    busyProbeTimeoutMs: 50,
    beforePhase2: ({ store, meshyGrantId }) => {
      store.pauseGrant(meshyGrantId);
    },
  });
  const elapsedMs = performance.now() - started;

  expect(elapsedMs).toBeLessThan(2_000);
  expect(result.gen3dOk).toBe(0);
  expect(typeof result.busyProbeFailure).toBe('string');
  expect(result.busyProbeFailure).toContain('busy-probe-timeout');
  const outcome = evaluateRelayLoad40(result);
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(outcome.reason).toBe('busy-probe-timeout');
    expect(outcome.diff).toContain('busy-probe-timeout');
  }
}, 1_500);
