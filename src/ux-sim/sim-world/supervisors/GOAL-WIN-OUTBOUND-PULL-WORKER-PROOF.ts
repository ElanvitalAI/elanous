import assert from 'node:assert/strict';
import { join } from 'node:path';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { deviceIdentity, enrollDevice } from '../../../kit/compute-grant/worker-device.js';
import { workerCapabilities, workerPolicy, workerRunDir } from '../../../kit/compute-grant/worker-local.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { spotJobs, pullPolicy, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { runAssignment, type Assignment } from '../../../kit/compute-grant/spot-run.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const prefix = 'GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = ['receipt', 'replay', 'incompatible', 'lost-network'].map(mode => ({
  id: mode === 'receipt' ? prefix : prefix + '-' + mode,
  title: 'Owned Windows relay worker: ' + mode,
  async run(ctx) {
    const store = new GrantStore(':memory:'), p = loadGrantPolicy();
    let at = Date.now(), upstream = 0;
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
      spot: { url: () => 'http://100.64.0.1', token: async () => 'synthetic-upstream', send: async () => {
        upstream++;
        return new Response(JSON.stringify({ event: { type: 'text', delta: 'Reviewed' } }) + '\n' + JSON.stringify({ done: true }),
          { headers: { 'content-type': 'application/x-ndjson' } });
      } } });
    const call = (action: string, body?: object, token?: string) => relay.handle(new Request('https://relay.invalid/v1/spot/' + action,
      { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) }));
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
        let lease = await (await call('lease', undefined, first.token)).json() as Assignment;
        assert.equal(lease.id, 'review'); // Removing the SQL capability filter leases bash-pregate here.
        if (mode === 'lost-network') {
          const next = await enroll('win-b');
          at += queue.policy.ttl + 1;
          const replacement = await (await call('lease', undefined, next.token)).json() as Assignment;
          assert.equal(replacement.id, lease.id); assert.notEqual(replacement.lease, lease.lease);
          assert.equal((await call('result', { id: lease.id, lease: lease.lease, receipt: {} }, first.token)).status, 409);
          lease = replacement;
          first.token = next.token;
        }
        await runAssignment(lease, new AbortController().signal, async result => {
          assert.equal((await call('result', { id: lease.id, lease: lease.lease, ...result }, first.token)).status, 200);
        }, { base: 'https://relay.invalid', save: async () => {} }, (url, init) => relay.handle(new Request(url, init)));
        assert.equal(upstream, 1);
        const saved = queue.admin('result', { id: 'review' }) as { result: { receipt: { steps: { stdout: string; rc: number }[] } } };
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
