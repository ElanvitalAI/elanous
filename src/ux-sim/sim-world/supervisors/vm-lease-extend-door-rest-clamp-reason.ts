// VM-LEASE-EXTEND-DOOR-REST-CLAMP-REASON — VM lease extension clamps to TTL and budget caps, records reason, and handles guardian requests
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resRoot } from '../../../res-graphs/burst.js';
import { emptyFakeVmState, fakeVmCloud } from '../../../res-graphs/vm-lease-fake.js';
import { extendVmLease, handleGuardianVmLeaseExtend, loadVmLeases, loadVmPolicy, requestVm, requestVmStop, tickVmLeases, vmLeasesPath } from '../../../res-graphs/vm-lease.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const prScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VM-LEASE-EXTEND-DOOR-REST-CLAMP-REASON',
    title: 'VM lease extension clamps to TTL and budget caps, records reason, and handles guardian requests',
    async run(ctx) {
      const seatState = mkdtempSync(join(ctx.universeRoot, 'vm-lease-clamp-reason-'));
      const root = resRoot(seatState);
      const receiptsPath = join(root, 'receipts.jsonl');
      const state = emptyFakeVmState();
      const cloud = fakeVmCloud(state);
      const policy = loadVmPolicy();
      const vault = new Map<string, string>();
      const now = new Date('2099-01-01T00:00:00.000Z');
      const deps = {
        cloud,
        policy,
        now: () => now,
        secrets: {
          set: (id: string, value: string) => { vault.set(id, value); },
          get: (id: string) => vault.get(id),
          delete: (id: string) => { vault.delete(id); },
        },
      };
      const request = (budgetUsd?: number, suffix = '00') => {
        const at = new Date(`2099-01-01T00:00:${suffix}.000Z`);
        const out = requestVm(root, policy, {
          provider: 'azure',
          os: 'windows11',
          regular: true,
          ttlMin: 60,
          budgetUsd,
          reason: 'Clamp and reason simulation',
          requester: 'OP',
          subscription: cloud.subscription(),
        }, at);
        assert.ok(out.ok, JSON.stringify(out));
        return out.lease;
      };

      const budgetLease = request(0.84, '00'); // $0.42/h × 2h max
      const ttlLease = request(undefined, '01'); // policy max_ttl_min = 1440 (24h)
      const guardianLease = request(0.84, '02'); // $0.42/h × 2h max
      assert.deepEqual(tickVmLeases(root, deps)?.map(({ to }) => to), ['active', 'active', 'active']);

      // E1: existing 5-arg / CLI refusal behavior stays as it is.
      const files = () => [vmLeasesPath(root), receiptsPath].map((file) => readFileSync(file, 'utf8'));
      const beforeRefusal = files();
      const cliRefusal = await simCli(['res', 'lease', 'extend', budgetLease.id, '--until', '2099-01-01T05:00:00.000Z'], {
        stateRoot: seatState,
        env: { ELANOUS_SEAT_STATE: seatState },
        allowPaths: [['res', 'lease', 'extend']],
      });
      assert.equal(cliRefusal.exitCode, 2, cliRefusal.stderr);
      assert.match(cliRefusal.stderr, /\(budget\).*Maximum allowed --until is 2099-01-01T02:00:00\.000Z/);
      assert.deepEqual(files(), beforeRefusal);

      // Edge: empty reason is refused and does not mutate state.
      const emptyReason = extendVmLease(root, policy, budgetLease.id, '2099-01-01T05:00:00.000Z', now, { clamp: true, reason: '   ' });
      assert.equal(emptyReason.ok, false);
      if (!emptyReason.ok) assert.equal(emptyReason.code, 'invalid-reason');
      assert.deepEqual(files(), beforeRefusal);

      // C1 (budget cap + reason): clamp to 2h budget cap and record supplied reason.
      const budgetOut = extendVmLease(root, policy, budgetLease.id, '2099-01-01T05:00:00.000Z', now, {
        clamp: true,
        reason: 'Longer debug run',
      });
      if (!budgetOut.ok) throw new Error(budgetOut.message);
      assert.equal(budgetOut.ok, true);
      assert.equal(budgetOut.clamped, true);
      assert.equal(budgetOut.clampedBy, 'budget');
      assert.equal(budgetOut.lease.expiresAt, '2099-01-01T02:00:00.000Z');
      assert.equal(budgetOut.lease.ttlMin, 120);
      assert.deepEqual(budgetOut.lease.extensions?.at(-1), {
        at: '2099-01-01T00:00:00.000Z',
        previousExpiresAt: '2099-01-01T01:00:00.000Z',
        expiresAt: '2099-01-01T02:00:00.000Z',
        reason: 'Longer debug run',
        clamped: true,
        clampedBy: 'budget',
        requestedUntil: '2099-01-01T05:00:00.000Z',
      });

      // Edge: extending again when already at the budget cap refuses rather than succeeding.
      const atCap = extendVmLease(root, policy, budgetLease.id, '2099-01-01T05:00:00.000Z', now, {
        clamp: true,
        reason: 'Already at cap',
      });
      assert.equal(atCap.ok, false);
      if (!atCap.ok) assert.equal(atCap.code, 'budget');

      // C1 (TTL cap + reason): clamp to 24h max-ttl cap and record supplied reason.
      const ttlOut = extendVmLease(root, policy, ttlLease.id, '2099-01-03T00:00:00.000Z', now, {
        clamp: true,
        reason: 'Finish overnight batch',
      });
      if (!ttlOut.ok) throw new Error(ttlOut.message);
      assert.equal(ttlOut.ok, true);
      assert.equal(ttlOut.clamped, true);
      assert.equal(ttlOut.clampedBy, 'max-ttl');
      assert.equal(ttlOut.lease.expiresAt, '2099-01-02T00:00:01.000Z');
      assert.equal(ttlOut.lease.ttlMin, 1440);
      assert.equal(ttlOut.lease.extensions?.at(-1)?.reason, 'Finish overnight batch');

      // C1 (guardian request handling): non-clamped reason recording, then budget-clamped extension.
      const guardianWarmOut = extendVmLease(root, policy, guardianLease.id, '2099-01-01T01:30:00.000Z', now, {
        requester: 'guardian',
        reason: 'Guardian warm keep',
      });
      if (!guardianWarmOut.ok) throw new Error(guardianWarmOut.message);
      assert.equal(guardianWarmOut.ok, true);
      assert.equal(guardianWarmOut.clamped, undefined);
      assert.equal(guardianWarmOut.lease.expiresAt, '2099-01-01T01:30:00.000Z');

      const guardianOut = extendVmLease(root, policy, guardianLease.id, '2099-01-01T04:00:00.000Z', now, {
        requester: 'guardian',
        reason: 'Guardian auto-extend for active capsule',
      });
      if (!guardianOut.ok) throw new Error(guardianOut.message);
      assert.equal(guardianOut.ok, true);
      assert.equal(guardianOut.clamped, true);
      assert.equal(guardianOut.clampedBy, 'budget');
      assert.equal(guardianOut.lease.expiresAt, '2099-01-01T02:00:00.000Z');

      // Free one slot to verify guardian TTL clamping with loop:guardian requester identity.
      assert.equal(requestVmStop(root, budgetLease.id, now)?.state, 'active');
      assert.deepEqual(tickVmLeases(root, deps), [{ id: budgetLease.id, from: 'active', to: 'stopped' }]);
      const guardianTtlLease = request(undefined, '03');
      assert.deepEqual(tickVmLeases(root, deps), [{ id: guardianTtlLease.id, from: 'requested', to: 'active' }]);
      const guardianTtlOut = extendVmLease(root, policy, guardianTtlLease.id, '2099-01-05T00:00:00.000Z', now, {
        requester: 'loop:guardian',
        reason: 'Guardian overnight TTL clamp',
      });
      if (!guardianTtlOut.ok) throw new Error(guardianTtlOut.message);
      assert.equal(guardianTtlOut.ok, true);
      assert.equal(guardianTtlOut.clamped, true);
      assert.equal(guardianTtlOut.clampedBy, 'max-ttl');
      assert.equal(guardianTtlOut.lease.expiresAt, '2099-01-02T00:00:03.000Z');

      const receipts = readFileSync(receiptsPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .filter((row) => row.kind === 'vm' && row.event === 'extended');
      assert.deepEqual(receipts.map((r) => [r.clampedBy ?? null, r.expiresAt, r.reason, r.requester ?? null]), [['budget', '2099-01-01T02:00:00.000Z', 'Longer debug run', null], ['max-ttl', '2099-01-02T00:00:01.000Z', 'Finish overnight batch', null], [null, '2099-01-01T01:30:00.000Z', 'Guardian warm keep', 'guardian'], ['budget', '2099-01-01T02:00:00.000Z', 'Guardian auto-extend for active capsule', 'guardian'], ['max-ttl', '2099-01-02T00:00:03.000Z', 'Guardian overnight TTL clamp', 'loop:guardian']]);
      assert.deepEqual(loadVmLeases(root).find((l) => l.id === guardianLease.id)?.extensions?.at(-1), { at: '2099-01-01T00:00:00.000Z', previousExpiresAt: '2099-01-01T01:30:00.000Z', expiresAt: '2099-01-01T02:00:00.000Z', reason: 'Guardian auto-extend for active capsule', requester: 'guardian', clamped: true, clampedBy: 'budget', requestedUntil: '2099-01-01T04:00:00.000Z' });

      ctx.recorder.event('vm-lease-extend-clamp-reason', {
        budgetClampedTo: budgetOut.lease.expiresAt,
        ttlClampedTo: ttlOut.lease.expiresAt,
        guardianClampedTo: guardianOut.lease.expiresAt,
        guardianTtlClampedTo: guardianTtlOut.lease.expiresAt,
      });
      return { ok: true };
    },
  },
];

const mainScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VM-LEASE-EXTEND-DOOR-REST-CLAMP-REASON-MAIN',
    title: 'Clamp VM lease extensions to TTL and budget caps and record supplied reason including guardian requests',
    async run(ctx) {
      const seatState = mkdtempSync(join(ctx.universeRoot, 'clamp-reason-'));
      const root = resRoot(seatState);
      const receiptsPath = join(root, 'receipts.jsonl');
      const state = emptyFakeVmState();
      const cloud = fakeVmCloud(state);
      const policy = loadVmPolicy();
      const vault = new Map<string, string>();
      let now = new Date('2099-01-01T00:00:00.000Z');
      const deps = {
        cloud,
        policy,
        now: () => now,
        secrets: {
          set: (id: string, value: string) => { vault.set(id, value); },
          get: (id: string) => vault.get(id),
          delete: (id: string) => { vault.delete(id); },
        },
      };
      const request = (reason: string, budgetUsd?: number) => {
        const out = requestVm(root, policy, {
          provider: 'azure',
          os: 'windows11',
          regular: true,
          ttlMin: 60,
          budgetUsd,
          reason,
          requester: 'OP',
          subscription: cloud.subscription(),
        }, now);
        assert.ok(out.ok, JSON.stringify(out));
        return out.lease;
      };
      const files = () => [vmLeasesPath(root), receiptsPath].map((file) => readFileSync(file, 'utf8'));
      const rowOf = (id: string) => loadVmLeases(root).find((lease) => lease.id === id);
      const extendedReceipts = (id: string) => readFileSync(receiptsPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.kind === 'vm' && entry.event === 'extended' && entry.id === id);

      const ttlLease = request('TTL clamp test');
      const budgetLease = request('Budget clamp test', 0.84); // $0.42/h * 2h
      const guardianLease = request('Guardian clamp test', 1.26); // $0.42/h * 3h
      assert.deepEqual(tickVmLeases(root, deps)?.map(({ to }) => to), ['active', 'active', 'active']);

      // E1 pinned behavior: without clamp, over-budget still refuses and writes nothing.
      const beforePinned = files();
      assert.deepEqual(extendVmLease(root, policy, budgetLease.id, '2099-01-01T05:00:00.000Z', now), {
        ok: false,
        code: 'budget',
        message: `VM lease ${budgetLease.id} exceeds the budget limit. Maximum allowed --until is 2099-01-01T02:00:00.000Z`,
      });
      assert.deepEqual(files(), beforePinned);

      // Empty reason refusal (both direct and guardian).
      assert.deepEqual(extendVmLease(root, policy, ttlLease.id, '2099-01-01T02:00:00.000Z', now, { reason: '   ' }), {
        ok: false,
        code: 'invalid-reason',
        message: 'extension reason must not be empty',
      });
      assert.deepEqual(handleGuardianVmLeaseExtend(root, policy, {
        id: guardianLease.id,
        until: '2099-01-01T02:00:00.000Z',
        reason: '   ',
      }, now), {
        ok: false,
        code: 'invalid-reason',
        message: 'guardian lease extension requires a non-empty reason',
      });
      assert.deepEqual(files(), beforePinned);

      // 1. Clamp to TTL cap and record supplied reason.
      const ttlOut = extendVmLease(root, policy, ttlLease.id, '2099-01-03T00:00:00.000Z', now, {
        clamp: true,
        reason: 'long build needs max ttl',
      });
      assert.equal(ttlOut.ok, true);
      if (ttlOut.ok) {
        assert.equal(ttlOut.clamped, true);
        assert.equal(ttlOut.clampedBy, 'max-ttl');
        assert.equal(ttlOut.lease.expiresAt, '2099-01-02T00:00:00.000Z');
        assert.equal(ttlOut.lease.ttlMin, 1440);
        assert.equal(ttlOut.lease.extendReason, 'long build needs max ttl');
      }
      assert.equal(rowOf(ttlLease.id)?.expiresAt, '2099-01-02T00:00:00.000Z');
      assert.equal(rowOf(ttlLease.id)?.extendReason, 'long build needs max ttl');
      assert.equal(rowOf(ttlLease.id)?.extensions?.length, 1);
      assert.deepEqual(extendedReceipts(ttlLease.id)[0], {
        at: '2099-01-01T00:00:00.000Z',
        kind: 'vm',
        event: 'extended',
        id: ttlLease.id,
        previousExpiresAt: '2099-01-01T01:00:00.000Z',
        expiresAt: '2099-01-02T00:00:00.000Z',
        reason: 'long build needs max ttl',
        clamped: true,
        clampedBy: 'max-ttl',
        requestedUntil: '2099-01-03T00:00:00.000Z',
      });
      // Repeated extend at TTL cap refuses cleanly.
      assert.equal(extendVmLease(root, policy, ttlLease.id, '2099-01-03T00:00:00.000Z', now, {
        clamp: true,
        reason: 'retry at cap',
      }).ok, false);

      // 2. Clamp to budget cap and record supplied reason.
      const budgetOut = extendVmLease(root, policy, budgetLease.id, '2099-01-01T05:00:00.000Z', now, {
        clamp: true,
        reason: 'finish integration run',
      });
      assert.equal(budgetOut.ok, true);
      if (budgetOut.ok) {
        assert.equal(budgetOut.clamped, true);
        assert.equal(budgetOut.clampedBy, 'budget');
        assert.equal(budgetOut.lease.expiresAt, '2099-01-01T02:00:00.000Z');
        assert.equal(budgetOut.lease.ttlMin, 120);
        assert.equal(budgetOut.lease.extendReason, 'finish integration run');
      }
      assert.equal(extendedReceipts(budgetLease.id)[0]?.reason, 'finish integration run');
      assert.equal(extendedReceipts(budgetLease.id)[0]?.clampedBy, 'budget');
      assert.equal(extendVmLease(root, policy, budgetLease.id, '2099-01-01T05:00:00.000Z', now, {
        clamp: true,
        reason: 'retry at budget cap',
      }).ok, false);

      // 3. Receipt write failure rolls back extendReason and extensions cleanly before recovery.
      const savedReceipts = readFileSync(receiptsPath, 'utf8');
      rmSync(receiptsPath, { force: true });
      mkdirSync(receiptsPath);
      const beforeRollback = readFileSync(vmLeasesPath(root), 'utf8');
      assert.throws(() => extendVmLease(root, policy, guardianLease.id, '2099-01-01T02:00:00.000Z', now, {
        clamp: true,
        reason: 'should roll back',
        requester: 'GUARDIAN',
      }));
      rmSync(receiptsPath, { recursive: true, force: true });
      writeFileSync(receiptsPath, savedReceipts);
      assert.equal(readFileSync(vmLeasesPath(root), 'utf8'), beforeRollback);

      // 4. Guardian request handling: clamps by default and records reason + requester.
      const guardianOut = handleGuardianVmLeaseExtend(root, policy, {
        id: guardianLease.id,
        until: '2099-01-01T04:00:00.000Z',
        reason: 'guardian patrol keeping active job',
      }, now);
      assert.equal(guardianOut.ok, true);
      if (guardianOut.ok) {
        assert.equal(guardianOut.clamped, true);
        assert.equal(guardianOut.clampedBy, 'budget');
        assert.equal(guardianOut.lease.expiresAt, '2099-01-01T03:00:00.000Z');
        assert.equal(guardianOut.lease.extendReason, 'guardian patrol keeping active job');
        assert.equal(guardianOut.lease.extensions?.[0]?.requester, 'guardian');
      }
      assert.equal(extendedReceipts(guardianLease.id)[0]?.requester, 'guardian');
      assert.equal(extendedReceipts(guardianLease.id)[0]?.reason, 'guardian patrol keeping active job');

      // Expiry tick stops all leases at their clamped deadlines with 0 leftover groups.
      now = new Date('2099-01-02T00:00:00.000Z');
      assert.deepEqual(tickVmLeases(root, deps)?.map(({ to }) => to), ['stopped', 'stopped', 'stopped']);
      assert.equal(Object.keys(state.groups).length, 0);

      ctx.recorder.event('clamp-reason', {
        ttlExpiresAt: rowOf(ttlLease.id)?.expiresAt,
        budgetExpiresAt: rowOf(budgetLease.id)?.expiresAt,
        guardianExpiresAt: rowOf(guardianLease.id)?.expiresAt,
      });
      return { ok: true };
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [...prScenarios, ...mainScenarios];
