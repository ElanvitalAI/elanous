// Exercise the real ledger and reconciler against an isolated fake cloud.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { LeaseLockError, withLeaseLock } from '../../../res-graphs/burst.js';
import { emptyFakeVmState, fakeVmCloud } from '../../../res-graphs/vm-lease-fake.js';
import { extendVmLease, loadVmLeases, loadVmPolicy, requestVm, requestVmStop, tickVmLeases } from '../../../res-graphs/vm-lease.js';
import type { SimWorldScenario } from '../types.js';
import { exerciseVmLeaseContention } from './vm-lease-contention.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VM-LEASE-EXTEND-SAME-LOCK',
  title: 'VM lease extension and stop share a lock',
  async run(ctx) {
    await exerciseVmLeaseContention(join(ctx.universeRoot, 'contention-extend-first'), 'extend');
    await exerciseVmLeaseContention(join(ctx.universeRoot, 'contention-stop-first'), 'stop');
    ctx.recorder.event('vm-lease-process-contention', { orders: ['extend-stop', 'stop-extend'], result: 'rejected' });
    const root = join(ctx.universeRoot, 'vm');
    const policy = loadVmPolicy();
    const cloud = fakeVmCloud(emptyFakeVmState());
    const now = new Date('2026-12-21T00:00:00.000Z');
    const secrets = new Map<string, string>();
    const deps = { cloud, policy, now: () => now, card: () => {}, secrets: {
      set: (id: string, value: string) => { secrets.set(id, value); },
      get: (id: string) => secrets.get(id), delete: (id: string) => { secrets.delete(id); },
    } };
    const request = () => requestVm(root, policy, { provider: 'azure', os: 'windows11', ttlMin: 120,
      reason: 'simulation', requester: 'OP', subscription: cloud.subscription(), egressIp: cloud.egressIp() }, now);
    const a = request(); const b = request();
    assert.equal(a.ok, true); assert.equal(b.ok, true);
    if (!a.ok || !b.ok) throw new Error('fixture requests refused');
    tickVmLeases(root, deps);
    assert.deepEqual(loadVmLeases(root).map(row => row.state), ['active', 'active']);
    const until = '2026-12-21T03:00:00.000Z';
    // Synthetic overlap: an existing ledger writer owns the actual shared lock.
    // Removing the extension's lock makes this assertion fail rather than silently passing.
    withLeaseLock(root, 'vm-lease', () => {
      assert.throws(() => extendVmLease(root, policy, a.lease.id, until, now), LeaseLockError);
      assert.throws(() => requestVmStop(root, a.lease.id, now), LeaseLockError);
    });
    assert.equal(requestVmStop(root, a.lease.id, now)?.stopReason, 'requester');
    const refused = extendVmLease(root, policy, a.lease.id, until, now);
    assert.equal(refused.ok, false);
    if (refused.ok) throw new Error('extension revived a stop request');
    assert.equal(refused.code, 'stop-requested');
    const extended = extendVmLease(root, policy, b.lease.id, until, now);
    assert.equal(extended.ok, true);
    let rows = loadVmLeases(root);
    assert.equal(rows[0]?.stopRequestedAt, '2026-12-21T00:00:00.000Z');
    assert.equal(rows[0]?.expiresAt, '2026-12-21T02:00:00.000Z');
    assert.equal(rows[1]?.expiresAt, '2026-12-21T03:00:00.000Z');
    tickVmLeases(root, deps);
    rows = loadVmLeases(root);
    assert.deepEqual(rows.map(row => row.state), ['stopped', 'active']);
    const stopped = extendVmLease(root, policy, a.lease.id, until, now);
    assert.equal(stopped.ok, false);
    if (stopped.ok) throw new Error('stopped VM reactivated');
    assert.equal(stopped.code, 'stopped');
    assert.equal(loadVmLeases(root)[0]?.state, 'stopped');
    ctx.recorder.event('vm-lease-overlap', { contention: 'rejected', stop: 'stopped', otherExpiry: rows[1]?.expiresAt });
    return { ok: true };
  },
}];
