import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resRoot } from '../../../res-graphs/burst.js';
import { emptyFakeVmState, fakeVmCloud } from '../../../res-graphs/vm-lease-fake.js';
import { extendVmLease, loadVmLeases, loadVmPolicy, requestVm, requestVmStop, tickVmLeases, vmLeasesPath } from '../../../res-graphs/vm-lease.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-VM-LEASE-EXTEND-DOOR-PROOF',
  title: 'VM lease extension respects policy and defers cleanup',
  async run(ctx) {
    const seatState = mkdtempSync(join(ctx.universeRoot, 'lease-extend-'));
    const root = resRoot(seatState);
    const receiptsPath = join(root, 'receipts.jsonl');
    const state = emptyFakeVmState();
    const cloud = fakeVmCloud(state);
    const policy = loadVmPolicy();
    const vault = new Map<string, string>();
    // The CLI uses the wall clock. Keep the simulated lease window ahead of it.
    let now = new Date('2099-01-01T00:00:00.000Z');
    const deps = { cloud, policy, now: () => now, secrets: {
      set: (id: string, value: string) => { vault.set(id, value); },
      get: (id: string) => vault.get(id),
      delete: (id: string) => { vault.delete(id); },
    } };
    const request = (budgetUsd?: number) => {
      const out = requestVm(root, policy, { provider: 'azure', os: 'windows11', regular: true,
        ttlMin: 60, budgetUsd, reason: 'Lease extension simulation', requester: 'OP', subscription: cloud.subscription() }, now);
      assert.ok(out.ok, JSON.stringify(out));
      return out.lease;
    };
    const budgetLease = request(0.84); // $0.42/h × two hours
    const ttlLease = request();
    assert.deepEqual(tickVmLeases(root, deps)?.map(({ to }) => to), ['active', 'active']);

    const cli = (id: string, until: string) => simCli(['res', 'lease', 'extend', id, '--until', until], {
      stateRoot: seatState, env: { ELANOUS_SEAT_STATE: seatState }, allowPaths: [['res', 'lease', 'extend']],
    });
    const files = () => [vmLeasesPath(root), receiptsPath].map((file) => readFileSync(file, 'utf8'));
    const refuse = async (id: string, until: string, message: RegExp) => {
      const before = files();
      const out = await cli(id, until);
      assert.equal(out.exitCode, 2, out.stderr);
      assert.match(out.stderr, message);
      assert.deepEqual(files(), before);
    };
    const oldEnd = '2099-01-01T01:00:00.000Z';
    const newEnd = '2099-01-01T02:00:00.000Z';
    const overBudget = '2099-01-01T02:00:00.001Z';
    await refuse(budgetLease.id, overBudget, /\(budget\).*Maximum allowed --until is 2099-01-01T02:00:00\.000Z/);
    await refuse(ttlLease.id, '2099-01-02T00:00:00.001Z', /\(max-ttl\).*Maximum allowed --until is 2099-01-02T00:00:00\.000Z/);
    await refuse(budgetLease.id, '2099-01-01T00:30:00.000Z', /\(not-forward\).*later than 2099-01-01T01:00:00\.000Z/);
    await refuse(budgetLease.id, oldEnd, /\(not-forward\)/);
    await refuse(budgetLease.id, '2099-01-01', /\(invalid-until\).*with a timezone/);

    const beforePolicyRefusal = files();
    const lowerBudgetPolicy = { ...policy, caps: { ...policy.caps, budgetUsdPerLease: 0.84 } };
    assert.deepEqual(extendVmLease(root, lowerBudgetPolicy, ttlLease.id, overBudget, now), {
      ok: false, code: 'budget',
      message: `VM lease ${ttlLease.id} exceeds the budget limit. Maximum allowed --until is 2099-01-01T02:00:00.000Z`,
    });
    assert.deepEqual(files(), beforePolicyRefusal);

    const beforeConcurrentTick = files();
    const refusals: ReturnType<typeof extendVmLease>[] = [];
    assert.deepEqual(tickVmLeases(root, { ...deps, cloud: { ...cloud, power: (target) => {
      if (target.lease.id === budgetLease.id) refusals.push(extendVmLease(root, policy, budgetLease.id, newEnd, now));
      return cloud.power(target);
    } } }), []);
    assert.deepEqual(refusals, [{ ok: false, code: 'busy', message: 'A VM reconcile is running. Retry the extension after it finishes' }]);
    assert.deepEqual(files(), beforeConcurrentTick);

    const out = await cli(budgetLease.resourceGroup, newEnd);
    assert.equal(out.exitCode, 0, out.stderr);
    assert.equal(out.stdout.trim(), `lease ${budgetLease.id} extended until 2099-01-01T02:00:00.000Z`);
    const row = () => loadVmLeases(root).find((lease) => lease.id === budgetLease.id);
    assert.equal(row()?.expiresAt, newEnd);
    assert.equal(row()?.ttlMin, 120);
    // Retrying the CLI must use the persisted deadline and leave a single receipt.
    await refuse(budgetLease.id, newEnd, /\(not-forward\).*later than 2099-01-01T02:00:00\.000Z/);
    const extensions = files()[1]!.trim().split('\n').map((line) => JSON.parse(line))
      .filter(({ kind, event }) => kind === 'vm' && event === 'extended');
    assert.equal(extensions.length, 1);
    const { id, previousExpiresAt, expiresAt } = extensions[0];
    assert.deepEqual({ id, previousExpiresAt, expiresAt }, { id: budgetLease.id, previousExpiresAt: oldEnd, expiresAt: newEnd });

    now = new Date(oldEnd);
    const beforeExpiredRefusal = files();
    assert.deepEqual(extendVmLease(root, policy, ttlLease.id, newEnd, now), {
      ok: false, code: 'expired', message: `VM lease ${ttlLease.id} expired at 2099-01-01T01:00:00.000Z`,
    });
    assert.deepEqual(files(), beforeExpiredRefusal);
    assert.deepEqual(tickVmLeases(root, deps), [{ id: ttlLease.id, from: 'active', to: 'stopped' }]);
    assert.equal(row()?.state, 'active');
    assert.ok(state.groups[budgetLease.resourceGroup]);
    await refuse(ttlLease.id, newEnd, /\(stopped\).*is stopped/);

    now = new Date(newEnd);
    state.leak.push(row()!.resources.vm!);
    assert.equal(tickVmLeases(root, deps)?.[0]?.to, 'stopping');
    assert.equal(row()?.stopReason, 'expired');
    await refuse(budgetLease.id, '2099-01-01T03:00:00.000Z', /\(stopping\).*is stopping/);
    state.leak.length = 0;
    assert.deepEqual(tickVmLeases(root, deps), [{ id: budgetLease.id, from: 'stopping', to: 'stopped' }]);
    assert.equal(row()?.stoppedAt, newEnd);
    assert.equal(state.groups[budgetLease.resourceGroup], undefined);

    // A stop request wins even before the next tick changes the active state.
    const pendingStop = request();
    assert.deepEqual(tickVmLeases(root, deps), [{ id: pendingStop.id, from: 'requested', to: 'active' }]);
    assert.equal(requestVmStop(root, pendingStop.id, now)?.state, 'active');
    await refuse(pendingStop.id, '2099-01-01T04:00:00.000Z', /\(stop-requested\).*pending stop request/);
    assert.deepEqual(tickVmLeases(root, deps), [{ id: pendingStop.id, from: 'active', to: 'stopped' }]);
    ctx.recorder.event('lease-extend', { id, previousExpiresAt, expiresAt, stoppedAt: row()?.stoppedAt });
    return { ok: true };
  },
}];
