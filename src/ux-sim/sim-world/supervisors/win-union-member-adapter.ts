import assert from 'node:assert/strict';
import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { deviceIdentity, enrollDevice } from '../../../kit/compute-grant/worker-device.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { spotJobs, pullPolicy, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { runAssignment, type Assignment } from '../../../kit/compute-grant/spot-run.js';
import { runOfficeMemberCheck, runLocalOfficeCheck, officePolicy } from '../../../kit/compute-grant/office-member.js';
import type { OfficeTransport } from '../../../kit/compute-grant/spot-work.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-UNION-MEMBER-ADAPTER', title: 'Two enrolled Windows members: fixed receipts, ownership, refusal and bounded silence',
  async run(ctx) {
    const store = new GrantStore(':memory:'), p = loadGrantPolicy(), policy = officePolicy();
    let at = Date.now(), probes = 0, enqueued = 0;
    const queue = spotJobs(store.db, { ...pullPolicy(p.spot!), wait: 1, poll: 1 }, () => at);
    const relay = makeGrantRelay({ store, policy: () => p, now: () => at, adapters: {}, keyFor: async () => null,
      peer: () => null, record: () => {} });
    const call = (action: string, body?: object, token?: string) => relay.handle(new Request('https://relay.invalid/v1/spot/' + action,
      { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
        body: body && JSON.stringify(body) }));
    const facts: HostFact[] = [0, 1].map(index => ({ host: `sim-${ctx.seed}-${index}`, tags: ['os:windows', 'billing:owned', 'role:office'],
      roles: ['test'], paid: false, paidApproved: false, hq: false, health: 'healthy', registryHealth: 'ready',
      priority: 1, ncpu: null, note: null, source: 'ledger' }));
    const host = facts[0]!.host, other = facts[1]!.host, tokens = new Map<string, string>();
    const signal = new AbortController().signal;
    const local = { platform: 'win32' as const, async probe() { probes++; return { appVersion: '0.4.25', freeDiskBytes: 4096 }; } };
    try {
      for (const fact of facts) {
        // Only the OS protection seam is synthetic; enrollment, signature and bearer verification are product code.
        const device = deviceIdentity(join(ctx.universeRoot, fact.host), { available: () => true,
          protect: bytes => bytes, unprotect: bytes => bytes });
        enrollDevice(store.db, p.spot!, fact.host, device.publicKey, facts, at);
        const { nonce } = await (await call('nonce', {})).json();
        const hello = await call('hello', device.hello(fact.host, nonce));
        assert.equal(hello.status, 200);
        const seat = await hello.json(); tokens.set(fact.host, seat.token);
        assert.equal((await call('heartbeat', { instanceId: fact.host, documentHash: seat.documentHash,
          capabilities: ['os:windows'] }, seat.token)).status, 200);
      }
      const owner = (name: string) => ({ seat: name, host: name, pool: 'owned', capabilities: ['os:windows'], roles: [] });
      const transport: OfficeTransport = async (op, input) => {
        if (op !== 'enqueue') return queue.admin(op, input as { id: string });
        enqueued++;
        const job = { ...input, version: 'sim', policyHash: 'a'.repeat(64), sha256: 'b'.repeat(64), bundle_url: '' } as SpotJob;
        const accepted = queue.admin('enqueue', job);
        // A different enrolled PC cannot steal a fresh job; an unregistered identity cannot lease either.
        const stranger = job.host === host ? other : host;
        assert.equal(queue.lease(owner(stranger), ['office-check']), null);
        assert.equal(queue.lease(owner('unregistered-' + ctx.seed), ['office-check']), null);
        assert.equal(queue.lease({ ...owner(job.host), pool: 'spot' }, ['office-check']), null);
        assert.equal(queue.lease({ ...owner(job.host), capabilities: ['posix'] }, ['office-check']), null);
        assert.equal((await call('lease', undefined, 'synthetic-invalid')).status, 401);
        const leased = await (await call('lease', undefined, tokens.get(job.host))).json() as Assignment;
        assert.equal(leased.id, job.id); assert.equal(leased.kind, 'office-check');
        assert.deepEqual(leased.requirements, ['os:windows']);
        await runAssignment(leased, signal, async body => {
          assert.equal((await call('result', { id: leased.id, lease: leased.lease, ...body }, tokens.get(job.host))).status, 200);
        }, undefined, async () => { throw Error('No bundle/network allowed'); }, local);
        return accepted;
      };
      for (const member of facts.filter(row => row.tags?.includes('role:office'))) {
        assert.deepEqual(await runOfficeMemberCheck(member.host, 'status', {}, policy.timeout, signal,
          { facts: () => facts, transport }), { ok: true, data: { appVersion: '0.4.25', freeDiskBytes: 4096 } });
      }
      assert.equal(probes, 2); assert.equal(enqueued, 2);
      assert.equal(store.db.query<{ n: number }, []>('SELECT count(*) n FROM spot_jobs WHERE result IS NOT NULL').get()!.n, 2);
      const refused = await runOfficeMemberCheck(host, 'run-script', { script: 'ignored' }, policy.timeout, signal,
        { facts: () => facts, transport });
      assert.equal(refused.ok, false); if (!refused.ok) assert.equal(refused.code, 'refused');
      const injected = await runOfficeMemberCheck(host, 'status', { argv: ['ignored'] }, policy.timeout, signal,
        { facts: () => facts, transport });
      assert.equal(injected.ok, false); assert.equal(enqueued, 2);
      assert.equal((await runLocalOfficeCheck({ verb: 'run-script', params: {} }, signal, local)).ok, false);
      assert.equal((await runLocalOfficeCheck({ verb: 'status', params: {} }, signal, { ...local, platform: 'linux' })).ok, false);
      const sample = store.db.query<{ envelope: string }, []>('SELECT envelope FROM spot_jobs LIMIT 1').get()!;
      const pending: SpotJob = { ...JSON.parse(sample.envelope), id: 'pending', deadline: at + p.spot!.ttl };
      assert.throws(() => queue.admin('enqueue', { ...pending, steps: [{ argv: ['ignored'] }] }));
      assert.throws(() => queue.admin('enqueue', { ...pending, target: other }));
      queue.admin('enqueue', pending);
      const leased = queue.lease(owner(pending.host), ['office-check']); assert.ok(leased);
      at += queue.policy.ttl + 1;
      // Refresh heartbeat but retain the lost lease: neither its original owner nor another PC may replay it.
      store.db.run('UPDATE expected_cells SET heartbeat=?', [at]);
      assert.equal(queue.lease(owner(host), ['office-check']), null);
      assert.equal(queue.lease(owner(other), ['office-check']), null);
      const offline = await runOfficeMemberCheck(host, 'status', {}, policy.timeout, signal,
        { facts: () => facts.map(row => ({ ...row, registryHealth: 'down' })), transport });
      assert.equal(offline.ok, false); if (!offline.ok) assert.equal(offline.code, 'member-offline');
      let observedSignal: AbortSignal | undefined;
      const began = performance.now();
      const silent = await runOfficeMemberCheck(host, 'status', {}, policy.poll, signal, { facts: () => facts,
        transport: async (_op, _input, supplied) => { observedSignal = supplied; return new Promise(() => {}); } });
      const elapsed = performance.now() - began;
      assert.equal(silent.ok, false); if (!silent.ok) assert.equal(silent.code, 'timeout');
      assert.ok(elapsed < policy.poll * 4); assert.equal(observedSignal?.aborted, true);
      const cancelled = new AbortController();
      const aborting = runOfficeMemberCheck(host, 'status', {}, policy.timeout, cancelled.signal, {
        facts: () => facts, transport: async () => { cancelled.abort(); return new Promise(() => {}); },
      });
      const aborted = await aborting;
      assert.equal(aborted.ok, false); if (!aborted.ok) assert.equal(aborted.code, 'refused');
      let sent = 0;
      const delayed = await runOfficeMemberCheck(host, 'status', {}, policy.poll, signal, {
        facts: async () => new Promise(() => {}), transport: async () => { sent++; return null; },
      });
      assert.equal(delayed.ok, false); if (!delayed.ok) assert.equal(delayed.code, 'timeout');
      assert.equal(sent, 0); assert.equal(probes, 2);
      ctx.recorder.event('office.member.proof', { receipts: 2, stolen: 0, replayed: 0, arbitraryCommands: 0,
        offline, silent, elapsedMs: Math.round(elapsed), shadow: false });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { store.close(); }
  },
}];
