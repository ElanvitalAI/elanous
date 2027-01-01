import assert from 'node:assert/strict';
import { join } from 'node:path';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { deviceIdentity, enrollDevice } from '../../../kit/compute-grant/worker-device.js';
import { workerCapabilities, workerPolicy, workerRunDir } from '../../../kit/compute-grant/worker-local.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { spotJobs, pullPolicy, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { pullLoop } from '../../../kit/compute-grant/spot-loop.js';
import { runAssignment, type Assignment } from '../../../kit/compute-grant/spot-run.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const SIM_BRAIN_UPSTREAM = 'http://100.64.0.1';
const prefix = 'GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF';
const STAGE_TIMEOUT_MS = 2000;
export type PullWorkerFault = 'lease-refused' | 'result-refused' | 'execute-hang';

async function waitStage(
  stage: string,
  promise: Promise<void>,
  opts: { worker: { busy(): boolean }; failure: () => string | null; timeoutMs?: number },
) {
  const timeoutMs = opts.timeoutMs ?? STAGE_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  let settled = false;
  void promise.then(() => { settled = true; });
  while (!settled) {
    const err = opts.failure();
    if (err) throw new Error(`${stage} failed: ${err}`);
    if (!opts.worker.busy()) {
      await Bun.sleep(0);
      if (settled) break;
      const postErr = opts.failure();
      throw new Error(`${stage} stopped before completion${postErr ? `: ${postErr}` : ' (worker became idle)'}`);
    }
    if (Date.now() >= deadline) throw new Error(`${stage} timed out after ${timeoutMs}ms`);
    await Promise.race([promise, Bun.sleep(5)]);
  }
}

async function waitIdle(
  stage: string,
  worker: { busy(): boolean },
  failure?: () => string | null,
  timeoutMs = STAGE_TIMEOUT_MS,
) {
  const deadline = Date.now() + timeoutMs;
  while (worker.busy()) {
    if (Date.now() >= deadline) {
      const err = failure?.();
      throw new Error(`${stage} worker still busy after ${timeoutMs}ms${err ? ` (${err})` : ''}`);
    }
    await Bun.sleep(1);
  }
}

export function createPullWorkerScenarios(fault?: PullWorkerFault, timeoutMs = STAGE_TIMEOUT_MS): readonly SimWorldScenario[] {
  return ['receipt', 'replay', 'incompatible', 'lost-network'].map(mode => ({
  id: mode === 'receipt' ? prefix : prefix + '-' + mode,
  title: 'Owned Windows relay worker: ' + mode,
  async run(ctx) {
    const store = new GrantStore(':memory:'), p = loadGrantPolicy();
    let at = Date.now(), upstream = 0;
    let holdUpstream: Promise<void> | null = null;
    const upstreamStarted = Promise.withResolvers<void>();
    // DPAPI is a device seam on Linux; signing and HQ verification use real Ed25519 keys.
    const wrap = { available: () => true, protect: (b: Uint8Array) => Buffer.concat([Buffer.from('wrapped:'), b]),
      unprotect: (b: Uint8Array) => { assert.equal(Buffer.from(b).subarray(0, 8).toString(), 'wrapped:'); return b.slice(8); } };
    const device = deviceIdentity(join(ctx.universeRoot, 'device'), wrap);
    assert.equal(deviceIdentity(join(ctx.universeRoot, 'device'), wrap).publicKey, device.publicKey);
    const caps = workerCapabilities('win32', () => null);
    assert.ok(!caps.includes('posix'));
    assert.equal(workerRunDir('win32', { LOCALAPPDATA: 'C:\\Users\\sim\\AppData\\Local' } as unknown as NodeJS.ProcessEnv), 'C:\\Users\\sim\\AppData\\Local\\Elanous\\run');
    const relay = makeGrantRelay({ store, policy: () => p, now: () => at, adapters: {}, keyFor: async () => null,
      peer: () => null, record: row => ctx.recorder.event('worker.relay', { ...row }),
      spot: { url: () => SIM_BRAIN_UPSTREAM, token: async () => 'synthetic-upstream', send: async () => {
        upstream++;
        if (fault === 'execute-hang') await new Promise<void>(() => {});
        if (upstream === 1 && holdUpstream) {
          upstreamStarted.resolve();
          await holdUpstream;
        }
        return new Response(JSON.stringify({ event: { type: 'text', delta: 'Reviewed' } }) + '\n' + JSON.stringify({ done: true }),
          { headers: { 'content-type': 'application/x-ndjson' } });
      } } });
    const relayHandle = async (req: Request) => {
      const path = new URL(req.url).pathname;
      if (fault === 'lease-refused' && path.endsWith('/lease')) return new Response('lease refused', { status: 403 });
      if (fault === 'result-refused' && path.endsWith('/result')) return new Response('result refused', { status: 409 });
      return relay.handle(req);
    };
    const call = (action: string, body?: object, token?: string) => relayHandle(new Request('https://relay.invalid/v1/spot/' + action,
      { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) }));
    const waitAbort = (signal?: AbortSignal | null) => new Promise<Response>(resolve => {
      if (signal?.aborted) resolve(Response.json(null));
      else signal?.addEventListener('abort', () => resolve(Response.json(null)), { once: true });
    });
    const enroll = async (host: string) => {
      const fact: HostFact = { host, tags: workerPolicy().enrollment_tags, roles: ['review', 'gate', 'test', 'hand'],
        paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 4, note: null, source: 'ledger' };
      assert.throws(() => enrollDevice(store.db, p.spot!, host, device.publicKey, [{ ...fact, tags: ['os:windows', 'billing:spot'] }], at));
      assert.throws(() => enrollDevice(store.db, p.spot!, host, device.publicKey, [{ ...fact, preemptible: true }], at));
      enrollDevice(store.db, p.spot!, host, device.publicKey, [fact], at);
      const { nonce } = await (await call('nonce', {})).json();
      const hello = device.hello(host, nonce);
      const response = await call('hello', hello);
      assert.equal(response.status, 200);
      const seat = await response.json();
      assert.equal((await call('heartbeat', { instanceId: host, documentHash: seat.documentHash, capabilities: caps }, seat.token)).status, 200);
      return { ...seat, hello };
    };
    try {
      const first = await enroll('win-a');
      const queue = spotJobs(store.db, pullPolicy(p.spot!), () => at);
      const job = (id: string, kind: SpotJob['kind'] = 'review'): SpotJob => ({ id, kind, host: 'win-a', ref: 'main',
        head: 'a'.repeat(40), budget: 60000, deadline: at + 3600000, bundle_url: kind === 'review' ? '' : 'https://relay.invalid/bundle',
        sha256: 'b'.repeat(64), policyHash: 'c'.repeat(64), version: 'sim', steps: [{ backend: 'sim', prompt: 'Review this change' }] });
      if (mode === 'replay') {
        assert.equal((await call('hello', first.hello)).status, 401);
        const spotId = 'i-' + 'a'.repeat(8);
        expectSpot(store.db, p.spot!, { instanceId: spotId, region: Object.keys(p.spot!.certificates)[0]!, accountId: '0'.repeat(12), pool: 'sim', roles: ['review'] }, at);
        const fresh = await (await call('nonce', {})).json();
        assert.equal((await call('hello', device.hello(spotId, fresh.nonce))).status, 401);
        const { nonce } = await (await call('nonce', {})).json();
        at += p.spot!.nonce + 1;
        assert.equal((await call('hello', device.hello('win-a', nonce))).status, 401);
        assert.equal(store.db.query<{ n: number }, []>('SELECT count(*) n FROM expected_cells WHERE token_sha256 IS NOT NULL').get()!.n, 1);
      } else {
        if (mode === 'incompatible') queue.admin('enqueue', job('bash-pregate', 'pregate'));
        queue.admin('enqueue', job('review'));
        let expectedSeat = 'win-a';
        if (mode === 'lost-network') {
          const releaseUpstream = Promise.withResolvers<void>();
          holdUpstream = releaseUpstream.promise;
          let networkLost = false;
          let oldLease = '';
          let failureA: string | null = null;
          const sendA = async (url: string, init: RequestInit) => {
            if (networkLost) throw new Error('network lost');
            const path = new URL(url).pathname;
            if (path.endsWith('/events')) return waitAbort(init.signal);
            const res = await relayHandle(new Request(url, init));
            if (!res.ok) failureA ??= `${path} -> ${res.status}`;
            if (path.endsWith('/lease') && res.ok) {
              const leased = await res.clone().json() as Assignment | null;
              if (leased) oldLease = leased.lease;
            }
            return res;
          };
          const workerA = pullLoop('https://relay.invalid', first.token, sendA,
            (j, signal, post, hooks) => runAssignment(j, signal, post, hooks, sendA));
          let workerB: ReturnType<typeof pullLoop> | undefined;
          try {
            await workerA.tick(undefined, true);
            await waitStage('lost-network:upstreamStarted', upstreamStarted.promise, { worker: workerA, failure: () => failureA, timeoutMs });
            assert.ok(oldLease, 'pullLoop must acquire lease before network loss');
            networkLost = true;
            assert.equal(workerA.busy(), true, 'worker A remains busy while the relay is unreachable');
            assert.equal(workerA.ticket()?.lease, oldLease, 'worker A keeps its old lease while retrying');
            releaseUpstream.resolve();

            const next = await enroll('win-b');
            at += queue.policy.ttl + 1;
            const doneB = Promise.withResolvers<void>();
            let failureB: string | null = null;
            const sendB = async (url: string, init: RequestInit) => {
              const path = new URL(url).pathname;
              if (path.endsWith('/events')) return waitAbort(init.signal);
              const res = await relayHandle(new Request(url, init));
              if (!res.ok) failureB ??= `${path} -> ${res.status}`;
              if (path.endsWith('/result') && res.ok) doneB.resolve();
              return res;
            };
            workerB = pullLoop('https://relay.invalid', next.token, sendB,
              (j, signal, post, hooks) => runAssignment(j, signal, post, hooks, sendB));
            await workerB.tick(undefined, true);
            await waitStage('lost-network:doneB', doneB.promise, { worker: workerB, failure: () => failureB, timeoutMs });
            await waitIdle('lost-network:workerB.idle', workerB, () => failureB, timeoutMs);

            // A's result retry is 2000 ms; leave a full retry interval of margin before declaring it stuck.
            // source: 내부 문서 `SIMKIT` §2
            networkLost = false;
            await waitIdle('lost-network:workerA.recovered', workerA, () => failureA, Math.max(timeoutMs, 5000));
            assert.equal(failureA, '/v1/spot/result -> 409', 'the relay rejects A after its lease expires');
          } finally {
            releaseUpstream.resolve();
            workerB?.close();
            workerA.close();
          }
          assert.equal((await call('result', { id: 'review', lease: oldLease, receipt: {} }, first.token)).status, 409);
          expectedSeat = 'win-b';
        } else {
          const leased: Assignment[] = [];
          const done = Promise.withResolvers<void>();
          let failure: string | null = null;
          const send = async (url: string, init: RequestInit) => {
            const path = new URL(url).pathname;
            if (path.endsWith('/events')) return waitAbort(init.signal);
            const res = await relayHandle(new Request(url, init));
            if (!res.ok) failure ??= `${path} -> ${res.status}`;
            if (path.endsWith('/lease') && res.ok) {
              const row = await res.clone().json() as Assignment | null;
              if (row) leased.push(row);
            }
            if (path.endsWith('/result') && res.ok) done.resolve();
            return res;
          };
          const worker = pullLoop('https://relay.invalid', first.token, send,
            (j, signal, post, hooks) => runAssignment(j, signal, post, hooks, send));
          try {
            await worker.tick(undefined, true);
            await waitStage(`${mode}:done`, done.promise, { worker, failure: () => failure, timeoutMs });
            await waitIdle(`${mode}:worker.idle`, worker, () => failure, timeoutMs);
          } finally {
            worker.close();
          }
          assert.equal(leased.length, 1);
          assert.equal(leased[0]!.id, 'review'); // Removing the SQL capability filter leases bash-pregate here.
        }
        assert.equal(upstream, mode === 'lost-network' ? 2 : 1);
        const saved = queue.admin('result', { id: 'review' }) as { result: { seat: string; receipt: { steps: { stdout: string; rc: number }[] } } };
        assert.equal(saved.result.seat, expectedSeat);
        assert.equal(saved.result.receipt.steps[0]!.stdout, 'Reviewed');
        assert.equal(saved.result.receipt.steps[0]!.rc, 0);
        assert.equal(store.db.query<{ n: number }, []>('SELECT count(*) n FROM spot_jobs WHERE result IS NOT NULL').get()!.n, 1);
        assert.equal(store.db.query<{ n: number }, []>('SELECT count(*) n FROM spot_jobs WHERE id=\'review\'').get()!.n, 1);
      }
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { store.close(); }
  },
}));
}
export const simWorldScenarios: readonly SimWorldScenario[] = createPullWorkerScenarios();
