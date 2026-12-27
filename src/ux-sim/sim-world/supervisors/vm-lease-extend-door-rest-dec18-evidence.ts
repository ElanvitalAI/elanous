// VM-LEASE-EXTEND-DOOR-REST-DEC18-EVIDENCE — Prove 11:47 Windows expiry, mutation failures, concurrency and recovery edges
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LeaseLockError, resRoot, withLeaseLock } from '../../../res-graphs/burst.js';
import { emptyFakeVmState, fakeVmCloud } from '../../../res-graphs/vm-lease-fake.js';
import { extendVmLease, loadVmLeases, loadVmPolicy, requestVm, tickVmLeases, vmLeasesPath } from '../../../res-graphs/vm-lease.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VM-LEASE-EXTEND-DOOR-REST-DEC18-EVIDENCE',
    title: 'Prove 11:47 Windows expiry, mutation failures, concurrency and recovery edges',
    async run(ctx) {
      const seatState = mkdtempSync(join(ctx.universeRoot, 'dec18-evidence-'));
      const root = resRoot(seatState);
      const receiptsPath = join(root, 'receipts.jsonl');
      const reconcileLockPath = join(root, 'vm-reconcile.lock');
      const leasesLockPath = join(root, 'leases.lock');
      const state = emptyFakeVmState();
      const cloud = fakeVmCloud(state);
      const policy = loadVmPolicy();
      const vault = new Map<string, string>();
      // The CLI uses the wall clock; keep the simulated 11:47 window ahead of it.
      let now = new Date('2099-12-18T10:47:00.000Z');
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
      const requestWin = (reason: string) => {
        const out = requestVm(root, policy, {
          provider: 'azure',
          os: 'windows11',
          regular: true,
          ttlMin: 60,
          budgetUsd: 2.0,
          reason,
          requester: 'OP',
          subscription: cloud.subscription(),
          egressIp: cloud.egressIp(),
        }, now);
        assert.ok(out.ok, JSON.stringify(out));
        return out.lease;
      };
      const cli = (id: string, until: string) => simCli(['res', 'lease', 'extend', id, '--until', until], {
        stateRoot: seatState,
        env: { ELANOUS_SEAT_STATE: seatState },
        allowPaths: [['res', 'lease', 'extend']],
      });
      const files = () => [vmLeasesPath(root), receiptsPath].map((file) => readFileSync(file, 'utf8'));
      const rowOf = (id: string) => loadVmLeases(root).find((lease) => lease.id === id);

      // 1. 11:47 Windows expiry scenario: extend keeps one Windows VM alive past 11:47 while the unextended one expires at 11:47.
      const keepLease = requestWin('11:47 Windows extend');
      const expireLease = requestWin('11:47 Windows expire');
      assert.deepEqual(tickVmLeases(root, deps)?.map(({ to }) => to), ['active', 'active']);
      assert.equal(keepLease.os, 'windows11');
      assert.equal(rowOf(keepLease.id)?.expiresAt, '2099-12-18T11:47:00.000Z');
      assert.equal(rowOf(expireLease.id)?.expiresAt, '2099-12-18T11:47:00.000Z');

      const extendCli = await cli(keepLease.id, '2099-12-18T21:47:00+09:00');
      assert.equal(extendCli.exitCode, 0, extendCli.stderr);
      assert.equal(extendCli.stdout.trim(), `lease ${keepLease.id} extended until 2099-12-18T12:47:00.000Z`);
      assert.equal(rowOf(keepLease.id)?.expiresAt, '2099-12-18T12:47:00.000Z');
      assert.equal(rowOf(keepLease.id)?.ttlMin, 120);

      now = new Date('2099-12-18T11:47:00.000Z');
      const beforeExpiredExtend = files();
      assert.deepEqual(extendVmLease(root, policy, expireLease.id, '2099-12-18T12:47:00.000Z', now), {
        ok: false,
        code: 'expired',
        message: `VM lease ${expireLease.id} expired at 2099-12-18T11:47:00.000Z`,
      });
      assert.deepEqual(files(), beforeExpiredExtend);

      assert.deepEqual(tickVmLeases(root, deps), [{ id: expireLease.id, from: 'active', to: 'stopped' }]);
      assert.equal(rowOf(expireLease.id)?.state, 'stopped');
      assert.equal(rowOf(expireLease.id)?.stopReason, 'expired');
      assert.equal(rowOf(expireLease.id)?.stoppedAt, '2099-12-18T11:47:00.000Z');
      assert.equal(state.groups[expireLease.resourceGroup], undefined);
      assert.equal(rowOf(keepLease.id)?.state, 'active');
      assert.ok(state.groups[keepLease.resourceGroup]);

      // 2. Mutation failures: receipt write failure rolls back vm-leases.json, releases locks, and recovers on retry.
      now = new Date('2099-12-18T11:48:00.000Z');
      const mutLease = requestWin('Mutation failure rollback');
      assert.deepEqual(tickVmLeases(root, deps), [{ id: mutLease.id, from: 'requested', to: 'active' }]);
      assert.equal(rowOf(mutLease.id)?.expiresAt, '2099-12-18T12:48:00.000Z');
      const savedReceipts = readFileSync(receiptsPath, 'utf8');
      rmSync(receiptsPath, { force: true });
      mkdirSync(receiptsPath);
      assert.throws(
        () => extendVmLease(root, policy, mutLease.id, '2099-12-18T13:48:00.000Z', now),
        /EISDIR|illegal operation on a directory/i,
      );
      assert.equal(rowOf(mutLease.id)?.expiresAt, '2099-12-18T12:48:00.000Z');
      assert.equal(rowOf(mutLease.id)?.ttlMin, 60);
      assert.equal(existsSync(reconcileLockPath), false);
      assert.equal(existsSync(leasesLockPath), false);

      const failedCli = await cli(mutLease.id, '2099-12-18T13:48:00.000Z');
      assert.equal(failedCli.exitCode, 2);
      assert.match(failedCli.stderr, /^VM lease extension failed:/);
      assert.equal(rowOf(mutLease.id)?.expiresAt, '2099-12-18T12:48:00.000Z');
      assert.equal(existsSync(reconcileLockPath), false);
      assert.equal(existsSync(leasesLockPath), false);

      rmSync(receiptsPath, { recursive: true, force: true });
      writeFileSync(receiptsPath, savedReceipts);
      const recovered = extendVmLease(root, policy, mutLease.id, '2099-12-18T13:48:00.000Z', now);
      assert.equal(recovered.ok, true);
      assert.equal(rowOf(mutLease.id)?.expiresAt, '2099-12-18T13:48:00.000Z');
      const mutReceipts = readFileSync(receiptsPath, 'utf8').trim().split('\n')
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.kind === 'vm' && entry.event === 'extended' && entry.id === mutLease.id);
      assert.equal(mutReceipts.length, 1);

      // 3. Concurrency and recovery edges: leases.lock contention, fresh reconcile lock busy, stale reconcile lock recovery, corrupt ledger refusal.
      withLeaseLock(root, 'vm-lease', () => {
        assert.throws(() => extendVmLease(root, policy, keepLease.resourceGroup, '2099-12-18T13:47:00.000Z', now), LeaseLockError);
        assert.equal(existsSync(reconcileLockPath), false);
      });
      mkdirSync(leasesLockPath);
      writeFileSync(join(leasesLockPath, 'owner.json'), JSON.stringify({ holder: 'vm-lease', pid: process.pid, at: now.toISOString() }));
      try {
        const lockCli = await cli(keepLease.resourceGroup, '2099-12-18T13:47:00.000Z');
        assert.equal(lockCli.exitCode, 2);
        assert.match(lockCli.stderr, /VM lease extension failed:.*leases\.lock held/);
        assert.equal(existsSync(reconcileLockPath), false);
      } finally {
        rmSync(leasesLockPath, { recursive: true, force: true });
      }

      const savedLedger = readFileSync(vmLeasesPath(root), 'utf8');
      writeFileSync(vmLeasesPath(root), '{broken-json');
      assert.throws(() => extendVmLease(root, policy, keepLease.id, '2099-12-18T13:47:00.000Z', now), /vm lease ledger unreadable/);
      assert.equal(readFileSync(vmLeasesPath(root), 'utf8'), '{broken-json');
      assert.equal(existsSync(reconcileLockPath), false);
      assert.equal(existsSync(leasesLockPath), false);
      writeFileSync(vmLeasesPath(root), savedLedger);

      mkdirSync(reconcileLockPath);
      const beforeBusy = files();
      assert.deepEqual(extendVmLease(root, policy, keepLease.id, '2099-12-18T13:47:00.000Z', now), {
        ok: false,
        code: 'busy',
        message: 'A VM reconcile is running. Retry the extension after it finishes',
      });
      assert.deepEqual(files(), beforeBusy);

      const staleAt = new Date(Date.now() - (policy.caps.reconcileLockStaleMin + 10) * 60_000);
      utimesSync(reconcileLockPath, staleAt, staleAt);
      const staleRecovered = extendVmLease(root, policy, keepLease.resourceGroup, '2099-12-18T13:47:00.000Z', now);
      assert.equal(staleRecovered.ok, true);
      assert.equal(existsSync(reconcileLockPath), false);
      assert.equal(rowOf(keepLease.id)?.expiresAt, '2099-12-18T13:47:00.000Z');

      now = new Date('2099-12-18T13:48:00.000Z');
      assert.deepEqual(tickVmLeases(root, deps)?.map((m) => [m.id, m.to]), [
        [keepLease.id, 'stopped'],
        [mutLease.id, 'stopped'],
      ]);
      assert.equal(Object.keys(state.groups).length, 0);

      ctx.recorder.event('dec18-evidence', {
        keepId: keepLease.id,
        expireId: expireLease.id,
        mutId: mutLease.id,
        finalGroups: Object.keys(state.groups).length,
      });
      return { ok: true };
    },
  },
];
