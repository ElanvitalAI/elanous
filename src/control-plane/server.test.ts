import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowedControlHostname, DEFAULT_CONTROL_PORT, ensureControlTokens, startControlServer } from './server.js';
import { issueMemberToken } from './member-tokens.js';
import { createLeaseHolderView, type LeaseHolderView } from './lease-holder.js';
import { ResourceLedger } from './ledger.js';
import { acquireLockSync } from '../storage/file-lock.js';
import type { RoleLeaseRead } from '../roles/role-lease.js';
import { createHash } from 'node:crypto';
import { runNexus } from '../nexus/index.js';
import { setTestStateRoot } from '../nexus/paths.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';

const roots: string[] = [];
const servers: Array<{ stop(): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const heldPrimary: LeaseHolderView = { async get() { return { holder: 'local', generation: 1, iAmHolder: true, known: true }; } };
function setup(leaseView?: LeaseHolderView) {
  const root = mkdtempSync(join(tmpdir(), 'elanous-control-'));
  roots.push(root);
  const server = startControlServer({ root, port: 0, ...(leaseView ? { leaseView } : {}) });
  servers.push(server);
  const tokens = ensureControlTokens(root);
  const call = (path: string, token?: string, method = 'GET', body?: unknown, leaseId?: string) => fetch(`${server.url}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(leaseId ? { 'x-port-lease-id': leaseId } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { root, server, tokens, call };
}

const record = { id: 'i1', kind: 'instance', machine: 'local', name: 'nexus', owner: 'forged', endpoint: 'http://127.0.0.1:31415', attrs: { load: 1 }, observedAt: 0, ttlMs: 30_000 };

test('warm worker lease API fences attempts and keeps the shared ledger authoritative', async () => {
  const { root, tokens, call } = setup(heldPrimary);
  const hostToken = issueMemberToken('local', root);
  const key = { context: 'local', imageDigest: 'sha256:image', lockHash: 'lock-a', architecture: 'arm64' };
  const worker = { workerId: 'worker-1', machine: 'local', podUid: 'pod-uid-1', key, ttlMs: 30_000 };
  expect((await call('/v1/workers/pod', tokens.query, 'POST', worker)).status).toBe(403);
  expect((await call('/v1/workers/pod', tokens.member, 'POST', worker)).status).toBe(403);
  expect((await call('/v1/workers/pod', hostToken, 'POST', { ...worker, podUid: '' })).status).toBe(400);
  expect((await call('/v1/resources/register', tokens.member, 'POST', {
    id: 'pod-worker-lease:worker-1', kind: 'pod-worker-lease', machine: 'local', name: 'worker-1', attrs: {}, ttlMs: 30_000,
  })).status).toBe(403);
  expect((await call('/v1/workers/pod', hostToken, 'POST', worker)).status).toBe(200);
  expect((await call('/v1/leases/pod-worker', hostToken, 'POST', { machine: 'other', key, runId: 'run-host', attemptId: 'attempt-host', ttlMs: 10_000 })).status).toBe(403);
  const claimed = await call('/v1/leases/pod-worker', tokens.member, 'POST', { machine: 'local', key, runId: 'run-1', attemptId: 'attempt-1', ttlMs: 10_000 });
  expect(claimed.status).toBe(200);
  const lease = await claimed.json() as { attrs: { leaseId: string; generation: number; state: string } };
  expect(lease.attrs.state).toBe('leased');
  expect((await call('/v1/leases/pod-worker', tokens.member, 'POST', { machine: 'local', key, runId: 'run-2', attemptId: 'attempt-2', ttlMs: 10_000 })).status).toBe(409);
  const observed = await (await call('/v1/resources?kind=pod-worker-lease', tokens.query)).json() as { resources: Array<{ attrs: Record<string, unknown> }> };
  expect(observed.resources).toHaveLength(1);
  expect(observed.resources[0]!.attrs.podUid).toBe('pod-uid-1');
  expect(observed.resources[0]!.attrs.idleTtlMs).toBe(30_000);
  expect(observed.resources[0]!.attrs.leaseId).toBeUndefined();
  expect(observed.resources[0]!.attrs.runId).toBeUndefined();
  expect(observed.resources[0]!.attrs.attemptId).toBeUndefined();
  expect((await call('/v1/resources/pod-worker-lease%3Aworker-1/heartbeat', tokens.member, 'POST', { attrs: { state: 'idle' } })).status).toBe(403);
  const path = '/v1/leases/pod-worker/worker-1';
  expect((await call(`${path}/release`, tokens.member, 'POST', { leaseId: 'wrong', generation: lease.attrs.generation })).status).toBe(409);
  expect((await call(`${path}/release`, tokens.member, 'POST', { leaseId: lease.attrs.leaseId, generation: lease.attrs.generation })).status).toBe(200);
  expect((await call('/v1/leases/pod-worker', tokens.member, 'POST', { machine: 'local', key, runId: 'run-2', attemptId: 'attempt-2', ttlMs: 10_000 })).status).toBe(409);
  expect((await call(`${path}/sanitize`, tokens.member, 'POST', { leaseId: lease.attrs.leaseId, generation: lease.attrs.generation })).status).toBe(403);
  expect((await call(`${path}/sanitize`, hostToken, 'POST', { leaseId: lease.attrs.leaseId, generation: lease.attrs.generation })).status).toBe(200);
  const next = await (await call('/v1/leases/pod-worker', tokens.member, 'POST', { machine: 'local', key, runId: 'run-2', attemptId: 'attempt-2', ttlMs: 10_000 })).json() as typeof lease;
  expect(next.attrs.generation).toBe(lease.attrs.generation + 1);
  expect((await call(`${path}/renew`, tokens.member, 'POST', { leaseId: lease.attrs.leaseId, generation: lease.attrs.generation })).status).toBe(409);
  expect((await call(`${path}/release`, tokens.member, 'POST', { leaseId: next.attrs.leaseId, generation: next.attrs.generation })).status).toBe(200);
  expect((await call(`${path}/sanitize`, hostToken, 'POST', { leaseId: next.attrs.leaseId, generation: next.attrs.generation })).status).toBe(200);
  expect((await call(`${path}/quarantine`, tokens.member, 'POST', { leaseId: next.attrs.leaseId,
    generation: next.attrs.generation, reason: 'reap-test' })).status).toBe(200);
  const reserved = await call(`${path}/reap`, hostToken, 'POST', { podUid: 'pod-uid-1' });
  expect(reserved.status).toBe(200);
  expect(await reserved.json()).toMatchObject({ attrs: { state: 'reaping', podUid: 'pod-uid-1' } });
  expect((await call('/v1/leases/pod-worker', tokens.member, 'POST', { machine: 'local', key,
    runId: 'run-3', attemptId: 'attempt-3', ttlMs: 10_000 })).status).toBe(409);
  expect(readFileSync(join(root, 'control', 'ledger.json'), 'utf8')).toContain('pod-worker-lease:worker-1');
});

test('machine token may acquire only its own warm worker lease; unrelated paths stay forbidden', async () => {
  const { root, tokens, call } = setup(heldPrimary);
  const msb1Token = issueMemberToken('msb1', root);
  const otherHostToken = issueMemberToken('mbp', root);
  const key = { context: 'k3d-pool', imageDigest: 'sha256:image', lockHash: 'lock-msb1', architecture: 'arm64' };
  const worker = { workerId: 'warm-msb1-1', machine: 'msb1', podUid: 'pod-uid-msb1', key, ttlMs: 30_000 };
  const otherWorker = { workerId: 'warm-mbp-1', machine: 'mbp', podUid: 'pod-uid-mbp', key, ttlMs: 30_000 };
  expect((await call('/v1/workers/pod', msb1Token, 'POST', worker)).status).toBe(200);
  expect((await call('/v1/workers/pod', otherHostToken, 'POST', otherWorker)).status).toBe(200);
  const lease = { machine: 'msb1', key, runId: 'gate-run', attemptId: 'gate-attempt', ttlMs: 10_000 };
  const crossHost = await call('/v1/leases/pod-worker', msb1Token, 'POST', { ...lease, machine: 'mbp' });
  expect(crossHost.status).toBe(403);
  expect(await crossHost.json()).toEqual({ error: 'machine-scope' });
  const otherHostDenied = await call('/v1/leases/pod-worker', otherHostToken, 'POST', lease);
  expect(otherHostDenied.status).toBe(403);
  expect(await otherHostDenied.json()).toEqual({ error: 'machine-scope' });
  const unspecifiedHostDenied = await call('/v1/leases/pod-worker', msb1Token, 'POST', { ...lease, machine: undefined });
  expect(unspecifiedHostDenied.status).toBe(403);
  expect(await unspecifiedHostDenied.json()).toEqual({ error: 'machine-scope' });
  const queryDenied = await call('/v1/leases/pod-worker', tokens.query, 'POST', lease);
  expect(queryDenied.status).toBe(403);
  expect(await queryDenied.json()).toEqual({ error: 'forbidden' });
  const unrelatedWriteDenied = await call('/v1/leases/pod-worker/warm-msb1-1/release', msb1Token, 'POST');
  expect(unrelatedWriteDenied.status).toBe(403);
  expect(await unrelatedWriteDenied.json()).toEqual({ error: 'worker-scope' });
  const acquired = await call('/v1/leases/pod-worker', msb1Token, 'POST', lease);
  expect(acquired.status).toBe(200);
  expect(await acquired.json()).toMatchObject({ machine: 'msb1', name: worker.workerId,
    attrs: { state: 'leased', runId: 'gate-run', attemptId: 'gate-attempt' } });
});

test('only the host token can atomically expire its exact idle Pod after TTL', async () => {
  const { root, tokens, call } = setup(heldPrimary);
  const hostToken = issueMemberToken('local', root);
  const otherHostToken = issueMemberToken('msb1', root);
  const key = { context: 'local', imageDigest: 'sha256:image', lockHash: 'lock-expire', architecture: 'arm64' };
  const worker = { workerId: 'worker-expire', machine: 'local', podUid: 'pod-expire', key, ttlMs: 10_000 };
  expect((await call('/v1/workers/pod', hostToken, 'POST', worker)).status).toBe(200);
  const ledgerPath = join(root, 'control', 'ledger.json');
  const stored = JSON.parse(readFileSync(ledgerPath, 'utf8')) as Array<{ id: string; observedAt: number }>;
  const storedRow = stored.find(row => row.id === 'pod-worker-lease:worker-expire')!;
  storedRow.observedAt = Date.now() - worker.ttlMs - 1;
  writeFileSync(ledgerPath, JSON.stringify(stored));
  const resource = await (await call('/v1/resources?kind=pod-worker-lease&name=worker-expire', tokens.query)).json() as {
    resources: Array<{ observedAt: number; ttlMs: number }>;
  };
  const row = resource.resources[0]!;
  const request = { podUid: 'pod-expire', expectedObservedAt: row.observedAt,
    expectedExpiresAtMs: row.observedAt + row.ttlMs };
  expect((await call('/v1/leases/pod-worker/worker-expire/expire', tokens.member, 'POST', request)).status).toBe(403);
  expect((await call('/v1/leases/pod-worker/worker-expire/expire', otherHostToken, 'POST', request)).status).toBe(403);
  expect((await call('/v1/leases/pod-worker/worker-expire/expire', hostToken, 'POST', {
    ...request, podUid: 'stale-uid',
  })).status).toBe(409);
  expect((await call('/v1/leases/pod-worker/worker-expire/expire', hostToken, 'POST', {
    ...request, expectedObservedAt: row.observedAt - 1,
  })).status).toBe(409);
  const expired = await call('/v1/leases/pod-worker/worker-expire/expire', hostToken, 'POST', request);
  expect(expired.status).toBe(200);
  expect(await expired.json()).toMatchObject({ attrs: { state: 'reaping', reason: 'idle-ttl-expired', podUid: 'pod-expire' } });
  expect((await call('/v1/leases/pod-worker/worker-expire/expire', hostToken, 'POST', request)).status).toBe(409);
});

test('idle Pod expiry rechecks primary after waiting for the ledger lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-worker-expire-primary-lock-'));
  roots.push(root);
  const key = { context: 'minih', imageDigest: 'sha256:image', lockHash: 'lock-expire', architecture: 'arm64' };
  const ledger = new ResourceLedger(root);
  const observedAt = Date.now() - 100;
  const row = ledger.registerPodWorker({ workerId: 'worker-expire-race', machine: 'minih', podUid: 'pod-expire-race',
    key, owner: 'host', ttlMs: 10 }, observedAt);
  let currentGeneration = 1;
  let freshReads = 0;
  const control = startControlServer({ root, port: 0, requireKnownLeaseForWrites: true,
    leaseView: { async get(options) {
      if (options?.fresh) freshReads++;
      return currentGeneration === 1
        ? { holder: 'local', generation: 1, iAmHolder: true, known: true }
        : { holder: 'other', generation: 2, iAmHolder: false, known: true };
    } } });
  servers.push(control);
  const release = acquireLockSync(`${ledger.path}.lock`);
  let response: Response;
  try {
    const pending = fetch(`${control.url}/v1/leases/pod-worker/worker-expire-race/expire`, {
      method: 'POST', headers: { authorization: `Bearer ${issueMemberToken('minih', root)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ podUid: 'pod-expire-race', expectedObservedAt: observedAt,
        expectedExpiresAtMs: observedAt + row.ttlMs }),
    });
    for (let i = 0; i < 100 && freshReads === 0; i++) await Bun.sleep(10);
    expect(freshReads).toBe(1);
    currentGeneration = 2;
    release();
    response = await pending;
  } catch (error) { release(); throw error; }
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: 'not-primary' });
  expect(ledger.list({ name: 'worker-expire-race' })[0]?.attrs).toMatchObject({ state: 'idle', podUid: 'pod-expire-race' });
});

test('warm worker writes fail closed when there is no primary observation', async () => {
  const { root, tokens, call } = setup();
  const host = issueMemberToken('local', root);
  const key = { context: 'local', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' };
  const response = await call('/v1/workers/pod', host, 'POST', { workerId: 'worker-1', machine: 'local', podUid: 'pod-uid-1', key, ttlMs: 30_000 });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'primary-unmeasured' });
  expect((await call('/v1/leases/pod-worker', tokens.member, 'POST', { machine: 'local', key, runId: 'r', attemptId: 'a', ttlMs: 10_000 })).status).toBe(409);
  expect(new ResourceLedger(root).list({ kind: 'pod-worker-lease' })).toEqual([]);
});

test('a legacy idle worker row without Pod UID cannot be allocated through the lease API', async () => {
  const { root, tokens, call } = setup(heldPrimary);
  const key = { context: 'local', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' };
  const ledger = new ResourceLedger(root);
  ledger.registerPodWorker({ workerId: 'legacy-worker', machine: 'local', podUid: 'old-uid', key, owner: 'host', ttlMs: 30_000 });
  const rows = JSON.parse(readFileSync(ledger.path, 'utf8')) as Array<{ attrs: Record<string, unknown> }>;
  delete rows[0]!.attrs.podUid;
  writeFileSync(ledger.path, JSON.stringify(rows));
  const response = await call('/v1/leases/pod-worker', tokens.member, 'POST', {
    machine: 'local', key, runId: 'run', attemptId: 'attempt', ttlMs: 10_000,
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'no-warm-worker' });
  expect(new ResourceLedger(root).list({ kind: 'pod-worker-lease' })[0]?.attrs.state).toBe('idle');
});

test('same worker ID cannot register a different or missing Pod UID and leaves the ledger unchanged', async () => {
  const { root, call } = setup(heldPrimary);
  const host = issueMemberToken('local', root);
  const key = { context: 'local', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' };
  const body = { workerId: 'worker-uid-fence', machine: 'local', podUid: 'first-uid', key, ttlMs: 30_000 };
  expect((await call('/v1/workers/pod', host, 'POST', body)).status).toBe(200);
  const ledger = new ResourceLedger(root);
  const original = readFileSync(ledger.path, 'utf8');
  for (const podUid of ['first-uid', 'replacement-uid']) {
    const response = await call('/v1/workers/pod', host, 'POST', { ...body, podUid });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'worker-id-used' });
    expect(readFileSync(ledger.path, 'utf8')).toBe(original);
  }
  const legacy = JSON.parse(original) as Array<{ attrs: Record<string, unknown> }>;
  delete legacy[0]!.attrs.podUid;
  writeFileSync(ledger.path, JSON.stringify(legacy));
  const before = readFileSync(ledger.path, 'utf8');
  const response = await call('/v1/workers/pod', host, 'POST', { ...body, podUid: 'replacement-uid' });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'worker-id-used' });
  expect(readFileSync(ledger.path, 'utf8')).toBe(before);
});

test('warm allocation rechecks primary after the request body instead of writing with an old generation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-worker-primary-'));
  roots.push(root);
  const key = { context: 'minih', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' };
  const ledger = new ResourceLedger(root);
  ledger.registerPodWorker({ workerId: 'worker-1', machine: 'minih', podUid: 'pod-uid-1', key, owner: 'host', ttlMs: 30_000 });
  const control = startControlServer({ root, port: 0, requireKnownLeaseForWrites: true,
    leaseView: { async get(options) { return options?.fresh
      ? { holder: 'other', generation: 2, iAmHolder: false, known: true }
      : { holder: 'local', generation: 1, iAmHolder: true, known: true }; } } });
  servers.push(control);
  const token = ensureControlTokens(root).member;
  const response = await fetch(`${control.url}/v1/leases/pod-worker`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ machine: 'minih', key, runId: 'run', attemptId: 'attempt', ttlMs: 10_000 }),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'not-primary', holder: 'other', generation: 2 });
  expect(response.headers.get('x-primary-generation')).toBe('2');
  expect(ledger.list({ kind: 'pod-worker-lease' })[0]?.attrs.state).toBe('idle');
});

test('warm allocation rejects a primary change while waiting for the ledger lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-worker-primary-lock-'));
  roots.push(root);
  const key = { context: 'minih', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' };
  const ledger = new ResourceLedger(root);
  ledger.registerPodWorker({ workerId: 'worker-1', machine: 'minih', podUid: 'pod-uid-1', key, owner: 'host', ttlMs: 30_000 });
  let currentGeneration = 1;
  let freshReads = 0;
  const control = startControlServer({ root, port: 0, requireKnownLeaseForWrites: true,
    leaseView: { async get(options) {
      if (options?.fresh) freshReads++;
      return currentGeneration === 1
        ? { holder: 'local', generation: 1, iAmHolder: true, known: true }
        : { holder: 'other', generation: 2, iAmHolder: false, known: true };
    } } });
  servers.push(control);
  const release = acquireLockSync(`${ledger.path}.lock`);
  let response: Response;
  try {
    const pending = fetch(`${control.url}/v1/leases/pod-worker`, {
      method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(root).member}`, 'content-type': 'application/json' },
      body: JSON.stringify({ machine: 'minih', key, runId: 'run', attemptId: 'attempt', ttlMs: 10_000 }),
    });
    for (let i = 0; i < 100 && freshReads === 0; i++) await Bun.sleep(10);
    expect(freshReads).toBe(1);
    currentGeneration = 2;
    release();
    response = await pending;
  } catch (error) { release(); throw error; }
  expect(response.status).toBe(409);
  expect(ledger.list({ kind: 'pod-worker-lease' })[0]?.attrs.state).toBe('idle');
  expect(freshReads).toBe(2);
});

test('a slow guarded primary read queues ordinary resource writes instead of failing them', async () => {
  let freshReads = 0;
  let releaseFresh!: () => void;
  let enteredFresh!: () => void;
  const waiting = new Promise<void>(resolve => { enteredFresh = resolve; });
  const hold = new Promise<void>(resolve => { releaseFresh = resolve; });
  const primary: LeaseHolderView = { async get(options) {
    if (options?.fresh && ++freshReads === 2) { enteredFresh(); await hold; }
    return { holder: 'local', generation: 1, iAmHolder: true, known: true };
  } };
  const { root, tokens, call } = setup(primary);
  const key = { context: 'local', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' };
  const workerWrite = call('/v1/workers/pod', issueMemberToken('local', root), 'POST',
    { workerId: 'worker-queue', machine: 'local', podUid: 'pod-uid-1', key, ttlMs: 30_000 });
  await waiting;
  const ordinaryWrite = call('/v1/resources/register', tokens.member, 'POST', record);
  await Bun.sleep(30);
  releaseFresh();
  expect((await workerWrite).status).toBe(200);
  expect((await ordinaryWrite).status).toBe(200);
  expect(new ResourceLedger(root).list()).toHaveLength(2);
});

test('NEXUS boot starts the separate authenticated control listener and releases it on shutdown', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-control-nexus-'));
  roots.push(root);
  setTestStateRoot(root);
  setElanousConfigDir(root);
  const reserved = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('reserved') });
  const controlPort = reserved.port;
  reserved.stop(true);
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const boot = runNexus({
    headless: true,
    headlessDoneForTesting: done,
    skipHeadlessSetupCheckForTesting: true,
    controlPort,
    skipHttpServer: true,
    skipRuntimeApi: true,
    skipSupervisor: true,
    skipEnvMigration: true,
    registerDaemonTab: false,
    registerSettingsTab: false,
    autoMountShare: false,
    mcpEnabled: false,
  });
  try {
    const path = join(root, 'control', 'tokens.json');
    const deadline = Date.now() + 3_000;
    while (!existsSync(path) && Date.now() < deadline) await Bun.sleep(10);
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const tokens = ensureControlTokens(root);
    // The HTTP/PWA listener is skipped: this port is owned by the separate control server.
    const liveUrl = `http://127.0.0.1:${controlPort}/v1/resources`;
    expect((await fetch(liveUrl)).status).toBe(401);
    const authorized = await fetch(liveUrl, { headers: { Authorization: `Bearer ${tokens.query}` } });
    expect(authorized.status).toBe(200);
    const resources = await authorized.json();
    expect(resources.resources).toHaveLength(1);
    expect(resources.resources[0]).toMatchObject({
      id: 'instance:msg-sse',
      kind: 'instance',
      name: 'msg-sse',
      attrs: { resident: true },
    });
    finish();
    await boot;
    await expect(fetch(liveUrl)).rejects.toThrow();
  } finally {
    finish();
    await boot;
    setTestStateRoot(null);
    resetElanousConfigDir();
  }
});

// ⛔ 관제부는 운영 넥서스와 «별도 프로세스»(RFC A2) — 넥서스 부팅은 관제부를 기본으로 띄우지 않고,
//    명시로 띄우다 실패해도(포트 점유) 넥서스 부팅은 막지 않는다. 🩸 2026-09-27: 종전엔 늘 31413 을 잡고 실패면 throw →
//    운영이 31413 을 쥔 뒤 모든 격리 데몬이 부팅에서 죽을 수 있었다.
test('NEXUS boot does not start the control listener by default, and a busy control port never blocks boot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-control-prod-boot-'));
  roots.push(root);
  setTestStateRoot(root);
  setElanousConfigDir(root);
  const common = {
    headless: true,
    skipHeadlessSetupCheckForTesting: true,
    skipHttpServer: true,
    skipRuntimeApi: true,
    skipSupervisor: true,
    skipEnvMigration: true,
    registerDaemonTab: false,
    registerSettingsTab: false,
    autoMountShare: false,
    mcpEnabled: false,
  } as const;
  const busy = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('busy') });
  try {
    // ① 기본: 관제부 토큰 파일이 생기지 않는다(= 관제부를 안 띄웠다).
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const boot = runNexus({ ...common, headlessDoneForTesting: done });
    await Bun.sleep(300);
    expect(existsSync(join(root, 'control', 'tokens.json'))).toBe(false);
    finish();
    await boot;
    // ② 대조: 명시한 관제 포트가 이미 점유돼도 넥서스 부팅은 끝까지 간다(예외 없음).
    let finish2!: () => void;
    const done2 = new Promise<void>(resolve => { finish2 = resolve; });
    const boot2 = runNexus({ ...common, headlessDoneForTesting: done2, controlPort: busy.port });
    await Bun.sleep(300);
    finish2();
    await expect(boot2).resolves.toBeDefined();
  } finally {
    busy.stop(true);
    setTestStateRoot(null);
    resetElanousConfigDir();
  }
});

test('NEXUS refuses a coordinator lease without its per-run identity before HTTP startup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-control-lease-boot-'));
  roots.push(root);
  setTestStateRoot(root);
  setElanousConfigDir(root);
  process.env.ELANOUS_TEST_COORDINATOR_LEASE_PORT = '31450';
  delete process.env.ELANOUS_TEST_COORDINATOR_LEASE_ID;
  try {
    await expect(runNexus({ detachForTesting: true, httpStartPort: 31450, skipHttpServer: true, skipSupervisor: true })).rejects.toThrow('missing coordinator lease id');
    expect(existsSync(join(root, 'nexus', '.lock'))).toBe(false);
  } finally {
    delete process.env.ELANOUS_TEST_COORDINATOR_LEASE_PORT;
    setTestStateRoot(null);
    resetElanousConfigDir();
  }
});

test('first startup creates independent 0600 tokens, preserves them across restart, and binds loopback', () => {
  const { root, server, tokens } = setup();
  const path = join(root, 'control', 'tokens.json');
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(new Set(Object.values(tokens)).size).toBe(3);
  expect(Object.values(tokens).every(v => /^[0-9a-f]{64}$/.test(v))).toBe(true);
  expect(server.hostname).toBe('127.0.0.1');
  server.stop();
  servers.splice(servers.indexOf(server), 1);
  const again = startControlServer({ root, port: 0 });
  servers.push(again);
  expect(again.hostname).toBe('127.0.0.1');
  expect(ensureControlTokens(root)).toEqual(tokens);
  expect(readFileSync(path, 'utf8')).toContain(tokens.member);
});

test('register and query enforce scope, filters, age, ownership, heartbeat and deletion without leaking tokens', async () => {
  const { root, tokens, call } = setup();
  expect((await call('/v1/resources')).status).toBe(401);
  expect((await call('/v1/resources', 'wrong')).status).toBe(401);
  expect((await call('/v1/resources/register', undefined, 'POST', record)).status).toBe(401);
  expect((await call('/v1/resources/register', tokens.query, 'POST', record)).status).toBe(403);
  expect((await call('/v1/resources/i1/heartbeat', undefined, 'POST', {})).status).toBe(401);
  expect((await call('/v1/resources/i1', undefined, 'DELETE')).status).toBe(401);
  expect((await call('/v1/resources/i1/heartbeat', tokens.query, 'POST', {})).status).toBe(403);
  expect((await call('/v1/resources/i1', tokens.query, 'DELETE')).status).toBe(403);
  const registered = await call('/v1/resources/register', tokens.member, 'POST', record);
  expect(registered.status).toBe(200);
  const responseText = await registered.text();
  for (const token of Object.values(tokens)) expect(responseText).not.toContain(token);
  expect(JSON.parse(responseText).owner).not.toBe('forged');
  const list = await call('/v1/resources?kind=instance&machine=local&name=nexus', tokens.query);
  expect(list.status).toBe(200);
  const body = await list.json() as { resources: Array<{ id: string; ageMs: number; expired: boolean }> };
  expect(body.resources).toHaveLength(1);
  expect(body.resources[0]!.id).toBe('i1');
  expect(body.resources[0]!.ageMs).toBeGreaterThanOrEqual(0);
  expect(body.resources[0]!.expired).toBe(false);
  expect((await (await call('/v1/resources?name=other', tokens.query)).json()).resources).toEqual([]);
  const updated = await call('/v1/resources/register', tokens.member, 'POST', { ...record, name: 'renamed' });
  expect(updated.status).toBe(200);
  expect((await call('/v1/resources', tokens.member)).status).toBe(200);
  expect((await call('/v1/resources/register', tokens.admin, 'POST', { ...record, id: 'admin-owned' })).status).toBe(200);
  expect((await call('/v1/resources/admin-owned', tokens.admin, 'DELETE')).status).toBe(204);
  expect((await call('/v1/resources/register', tokens.admin, 'POST', record)).status).toBe(403);
  expect((await call('/v1/resources/i1/heartbeat', tokens.admin, 'POST', {})).status).toBe(403);
  expect((await call('/v1/resources/i1', tokens.admin, 'DELETE')).status).toBe(403);
  expect((await call('/v1/resources/i1/heartbeat', tokens.member, 'POST', { attrs: { load: 2 } })).status).toBe(200);
  const rows = (await (await call('/v1/resources', tokens.query)).json()).resources;
  expect(rows).toHaveLength(1);
  expect(rows[0].attrs).toEqual({ load: 2 });
  expect(statSync(join(root, 'control', 'ledger.json')).mode & 0o777).toBe(0o600);
  expect((await call('/v1/resources/i1', tokens.member, 'DELETE')).status).toBe(204);
  expect((await (await call('/v1/resources', tokens.query)).json()).resources).toEqual([]);
});

test('member port leases require authentication and can only be released by their owner', async () => {
  const { tokens, call } = setup();
  const request = { machine: 'local', purpose: 'test-nexus', ttlMs: 30_000 };
  expect((await call('/v1/leases/port', undefined, 'POST', request)).status).toBe(401);
  expect((await call('/v1/leases/port', tokens.query, 'POST', request)).status).toBe(403);
  expect((await call('/v1/leases/port', tokens.admin, 'POST', request)).status).toBe(403);
  expect((await call('/v1/leases/port', tokens.member, 'POST', { ...request, ttlMs: 0 })).status).toBe(400);
  expect((await call('/v1/leases/port', tokens.member, 'POST', { ...request, machine: ' ' })).status).toBe(400);
  const first = await call('/v1/leases/port', tokens.member, 'POST', request);
  expect(first.status).toBe(200);
  const lease = await first.json() as { port: number; lease: { kind: string; owner: string; attrs: { leaseId: string } } };
  const leaseId = lease.lease.attrs.leaseId;
  expect(leaseId).toMatch(/^[0-9a-f-]{36}$/);
  expect(lease.port).toBe(31450);
  expect(lease.lease.kind).toBe('port-lease');
  expect(JSON.stringify(lease)).not.toContain(tokens.member);
  const visible = await (await call('/v1/resources?kind=port-lease', tokens.query)).json() as { resources: Array<{ attrs: Record<string, unknown> }> };
  expect(visible.resources[0]?.attrs.leaseId).toBeUndefined();
  expect(visible.resources[0]?.attrs.port).toBe(31450);
  expect((await (await call('/v1/leases/port', tokens.member, 'POST', request)).json()).port).toBe(31451);
  expect((await call('/v1/leases/port/31450/heartbeat', undefined, 'POST')).status).toBe(401);
  expect((await call('/v1/leases/port/31450/heartbeat', tokens.query, 'POST')).status).toBe(403);
  expect((await call('/v1/leases/port/31450/heartbeat', tokens.admin, 'POST')).status).toBe(403);
  expect((await call('/v1/leases/port/31450/heartbeat', tokens.member, 'POST')).status).toBe(400);
  expect((await call('/v1/leases/port/31450/heartbeat', tokens.member, 'POST', undefined, 'wrong')).status).toBe(403);
  const renewed = await call('/v1/leases/port/31450/heartbeat', tokens.member, 'POST', undefined, leaseId);
  expect(renewed.status).toBe(200);
  expect((await renewed.json()).attrs.port).toBe(31450);
  expect((await call('/v1/leases/port/31415/heartbeat', tokens.member, 'POST')).status).toBe(400);
  expect((await call('/v1/leases/port/31450', undefined, 'DELETE')).status).toBe(401);
  expect((await call('/v1/leases/port/31450', tokens.member, 'DELETE')).status).toBe(400);
  expect((await call('/v1/leases/port/31450', tokens.member, 'DELETE', undefined, 'wrong')).status).toBe(403);
  expect((await call('/v1/leases/port/31450', tokens.member, 'DELETE', undefined, leaseId)).status).toBe(204);
  expect((await call('/v1/leases/port/31450/heartbeat', tokens.member, 'POST', undefined, leaseId)).status).toBe(404);
  const reclaimed = await (await call('/v1/leases/port', tokens.member, 'POST', request)).json() as { port: number; lease: { attrs: { leaseId: string } } };
  expect(reclaimed.port).toBe(31450);
  expect((await call('/v1/leases/port/31450', tokens.query, 'DELETE')).status).toBe(403);
  expect((await call('/v1/leases/port/31450', tokens.admin, 'DELETE')).status).toBe(403);
  expect((await call('/v1/leases/port/31415', tokens.member, 'DELETE')).status).toBe(400);
  expect(reclaimed.lease.attrs.leaseId).not.toBe(leaseId);
  expect((await call('/v1/leases/port/31450/heartbeat', tokens.member, 'POST', undefined, leaseId)).status).toBe(403);
  expect((await call('/v1/leases/port/31450', tokens.member, 'DELETE', undefined, leaseId)).status).toBe(403);
  expect((await call('/v1/leases/port/31450', tokens.member, 'DELETE', undefined, reclaimed.lease.attrs.leaseId)).status).toBe(204);
  expect((await (await call('/v1/leases/port', tokens.member, 'POST', request)).json()).port).toBe(31450);
  expect((await call('/v1/resources/register', tokens.member, 'POST', { ...record, id: 'port-lease:31450', kind: 'port-lease' })).status).toBe(403);
  expect((await call('/v1/resources/port-lease%3A31450/heartbeat', tokens.member, 'POST', {})).status).toBe(403);
  expect((await call('/v1/resources/port-lease%3A31450', tokens.member, 'DELETE')).status).toBe(403);
  expect((await call('/v1/leases/port', tokens.member, 'POST', { ...request, excluded: [31415] })).status).toBe(400);
  expect((await (await call('/v1/leases/port', tokens.member, 'POST', { ...request, excluded: [31450] })).json()).port).toBe(31452);
});

test('expired port reallocation with the same member token rejects the previous run identity', async () => {
  const { tokens, call } = setup();
  const request = { machine: 'local', purpose: 'test-nexus', ttlMs: 1 };
  const first = await (await call('/v1/leases/port', tokens.member, 'POST', request)).json() as { port: number; lease: { attrs: { leaseId: string } } };
  await Bun.sleep(5);
  const second = await (await call('/v1/leases/port', tokens.member, 'POST', { ...request, ttlMs: 30_000 })).json() as typeof first;
  expect(second.port).toBe(first.port);
  expect(second.lease.attrs.leaseId).not.toBe(first.lease.attrs.leaseId);
  const path = `/v1/leases/port/${first.port}`;
  expect((await call(`${path}/heartbeat`, tokens.member, 'POST', undefined, first.lease.attrs.leaseId)).status).toBe(403);
  expect((await call(path, tokens.member, 'DELETE', undefined, first.lease.attrs.leaseId)).status).toBe(403);
  const renewed = await call(`${path}/heartbeat`, tokens.member, 'POST', undefined, second.lease.attrs.leaseId);
  expect(renewed.status).toBe(200);
  expect((await renewed.json() as { attrs: { leaseId?: string } }).attrs.leaseId).toBeUndefined();
  expect((await call(path, tokens.member, 'DELETE', undefined, second.lease.attrs.leaseId)).status).toBe(204);
});

test('untrusted owner, malformed registration and unknown route cannot change the ledger', async () => {
  const { tokens, call } = setup();
  expect((await call('/v1/resources/register', tokens.member, 'POST', { ...record, ttlMs: -1 })).status).toBe(400);
  expect((await call('/v1/resources/i1/heartbeat', tokens.member, 'POST', {})).status).toBe(404);
  expect((await call('/v1/resources/i1', tokens.member, 'DELETE')).status).toBe(404);
  expect((await call('/v1/tokens', tokens.admin)).status).toBe(404);
});

test('binding rejects public and wildcard hosts before startup and accepts only loopback or tailnet', () => {
  for (const host of ['0.0.0.0', '8.8.8.8', 'localhost', '127.0.0.2', '100.63.255.255', '100.128.0.1', '100.83.1.069']) {
    expect(allowedControlHostname(host)).toBe(false);
    expect(() => startControlServer({ hostname: host, root: join(tmpdir(), 'not-created') })).toThrow('invalid control hostname');
  }
  for (const host of ['127.0.0.1', '::1', '100.64.0.0', '100.83.1.69', '100.127.255.255']) expect(allowedControlHostname(host)).toBe(true);
  const { root } = setup();
  const ipv6 = startControlServer({ root, port: 0, hostname: '::1' });
  servers.push(ipv6);
  expect(ipv6.hostname).toBe('::1');
  expect(new URL(ipv6.url).hostname).toBe('[::1]');
});

test('machine tokens only write their machine and keep ownership after reissue', async () => {
  const { root, tokens, call } = setup();
  const gateMember = issueMemberToken('msb1', root);
  const mbp = issueMemberToken('mbp', root);
  const own = { ...record, machine: 'msb1' };
  expect((await call('/v1/resources/register', gateMember, 'POST', own)).status).toBe(200);
  const owner = createHash('sha256').update('machine:msb1').digest('hex');
  const listed = await call('/v1/resources', gateMember);
  expect(listed.status).toBe(200);
  expect((await listed.json() as { resources: Array<{ owner: string }> }).resources[0]?.owner).toBe(owner);
  const other = { ...record, id: 'mbp1', machine: 'mbp' };
  expect((await call('/v1/resources/register', tokens.member, 'POST', other)).status).toBe(200);
  for (const [path, method, body] of [
    ['/v1/resources/register', 'POST', { ...own, machine: 'mbp', id: 'new' }],
    ['/v1/resources/register', 'POST', { ...own, machine: 'msb1', id: 'mbp1' }],
    ['/v1/resources/mbp1/heartbeat', 'POST', {}],
    ['/v1/resources/mbp1', 'DELETE', undefined],
    ['/v1/resources/i1/heartbeat', 'POST', { machine: 'mbp' }],
  ] as const) {
    const response = await call(path, gateMember, method, body);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'machine-scope' });
  }
  expect((await call('/v1/resources/i1/heartbeat', gateMember, 'POST', {})).status).toBe(200);
  const next = issueMemberToken('msb1', root);
  expect((await call('/v1/resources', gateMember)).status).toBe(401);
  const updated = await call('/v1/resources/register', next, 'POST', { ...own, name: 'new-name' });
  expect(updated.status).toBe(200);
  expect((await updated.json() as { owner: string }).owner).toBe(owner);
  expect((await call('/v1/resources/i1', next, 'DELETE')).status).toBe(204);
  expect((await call('/v1/resources/mbp1', mbp, 'DELETE')).status).toBe(403);
});

test('machine-scoped port leases reject other machines on allocation and target operations', async () => {
  const { root, call } = setup();
  const gateMember = issueMemberToken('msb1', root);
  const mbp = issueMemberToken('mbp', root);
  const request = { machine: 'msb1', purpose: 'test', ttlMs: 30_000 };
  const rejected = await call('/v1/leases/port', gateMember, 'POST', { ...request, machine: 'mbp' });
  expect(rejected.status).toBe(403);
  expect(await rejected.json()).toEqual({ error: 'machine-scope' });
  const allocated = await call('/v1/leases/port', gateMember, 'POST', request);
  expect(allocated.status).toBe(200);
  const { port, lease } = await allocated.json() as { port: number; lease: { owner: string; attrs: { leaseId: string } } };
  expect(lease.owner).toBe(createHash('sha256').update('machine:msb1').digest('hex'));
  const url = `/v1/leases/port/${port}`;
  for (const path of [url, `${url}/heartbeat`]) {
    const response = await call(path, mbp, path === url ? 'DELETE' : 'POST', undefined, lease.attrs.leaseId);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'machine-scope' });
  }
  const next = issueMemberToken('msb1', root);
  expect((await call(`${url}/heartbeat`, next, 'POST', undefined, lease.attrs.leaseId)).status).toBe(200);
  expect((await call(url, next, 'DELETE', undefined, lease.attrs.leaseId)).status).toBe(204);
});

test('lease holder gates every write, keeps queries and scopes, and stamps every response with generation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-control-holder-'));
  roots.push(root);
  let reading: RoleLeaseRead = { kind: 'present', doc: { holder: 'msb1', generation: 7, state: 'held', renewedAt: 1 } };
  let time = 0;
  const leaseView = createLeaseHolderView({ machine: 'mbp', read: () => reading, ttlMs: 10, now: () => time });
  const server = startControlServer({ root, port: 0, leaseView });
  servers.push(server);
  const tokens = ensureControlTokens(root);
  const call = (path: string, method = 'GET', credential?: string, body?: unknown) => fetch(`${server.url}${path}`, {
    method, headers: { ...(credential ? { authorization: `Bearer ${credential}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const noLease = setup();
  const noLeasePrimary = await noLease.call('/v1/primary');
  expect(noLeasePrimary.status).toBe(200);
  expect(await noLeasePrimary.json()).toEqual({ holder: null, generation: null, known: false });
  expect(noLeasePrimary.headers.get('x-primary-generation')).toBeNull();
  const noLeaseWrite = await noLease.call('/v1/resources/register', noLease.tokens.member, 'POST', record);
  expect(noLeaseWrite.status).toBe(200);
  expect(noLeaseWrite.headers.get('x-primary-generation')).toBeNull();
  const primary = await call('/v1/primary');
  expect(primary.status).toBe(200);
  expect(await primary.json()).toEqual({ holder: 'msb1', generation: 7, known: true });
  expect(primary.headers.get('x-primary-generation')).toBe('7');
  const rejected = await call('/v1/resources/register', 'POST', tokens.member, record);
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toEqual({ error: 'not-primary', holder: 'msb1', generation: 7 });
  expect(rejected.headers.get('x-primary-generation')).toBe('7');
  const query = await call('/v1/resources', 'GET', tokens.query);
  expect(query.status).toBe(200);
  expect(query.headers.get('x-primary-generation')).toBe('7');
  expect((await query.json()).resources).toEqual([]);
  expect((await call('/v1/resources/register', 'POST', tokens.query, record)).status).toBe(403);
  const unauthorized = await call('/v1/resources/register', 'POST', undefined, record);
  expect(unauthorized.status).toBe(401);
  expect(unauthorized.headers.get('x-primary-generation')).toBe('7');
  expect((await call('/v1/resources/i1/heartbeat', 'POST', tokens.member, {})).status).toBe(409);
  expect((await call('/v1/resources/i1', 'DELETE', tokens.member)).status).toBe(409);
  expect((await call('/v1/leases/port', 'POST', tokens.member, { machine: 'local', purpose: 'test', ttlMs: 1000 })).status).toBe(409);
  expect((await call('/v1/leases/port/31450/heartbeat', 'POST', tokens.member)).status).toBe(409);
  expect((await call('/v1/leases/port/31450', 'DELETE', tokens.member)).status).toBe(409);
  expect((await call('/missing')).headers.get('x-primary-generation')).toBe('7');
  time = 10;
  reading = { kind: 'present', doc: { holder: 'mbp', generation: 8, state: 'held', renewedAt: 2 } };
  const accepted = await call('/v1/resources/register', 'POST', tokens.member, record);
  expect(accepted.status).toBe(200);
  expect(accepted.headers.get('x-primary-generation')).toBe('8');
  time = 20;
  reading = { kind: 'unmeasured', why: 'offline' };
  const unknown = await call('/v1/resources/register', 'POST', tokens.member, { ...record, id: 'i2' });
  expect(unknown.status).toBe(200);
  expect(unknown.headers.get('x-primary-generation')).toBeNull();
  expect(await (await call('/v1/primary')).json()).toEqual({ holder: null, generation: null, known: false });
});

test('the server clips an oversized port-lease ttl to the 24-hour cap', async () => {
  const { tokens, call } = setup();
  const res = await call('/v1/leases/port', tokens.member, 'POST', { machine: 'local', purpose: 'test-nexus', ttlMs: 10 * 365 * 24 * 60 * 60 * 1000 });
  expect(res.status).toBe(200);
  const body = await res.json() as { lease: { ttlMs: number } };
  expect(body.lease.ttlMs).toBe(24 * 60 * 60 * 1000);
});
