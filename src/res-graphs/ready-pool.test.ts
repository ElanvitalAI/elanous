import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyReadinessProbe,
  createPoolUnit,
  forecastReadyTarget,
  invalidateOnRailShaChange,
  leaseReadyUnit,
  lintVmRoles,
  loadReadyPoolPolicy,
  readyPoolPaths,
  readReadyPoolState,
  reconcileReadyPoolTick,
  releaseLeasedUnit,
  stopPoolUnit,
  writeReadyPoolState,
  type ReadyPoolState,
  type VmRoleSpec,
} from './ready-pool.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function baseSpecs(): VmRoleSpec[] {
  return [
    { id: 'pod-1', kind: 'pod', role: 'hand-worker', owner: 'RES', wake: 'demand', sleep: 'idle-30m', hourlyCostUsd: 2 },
    { id: 'pod-2', kind: 'pod', role: 'hand-worker', owner: 'RES', wake: 'demand', sleep: 'idle-30m', hourlyCostUsd: 2 },
    { id: 'vm-burst-1', kind: 'vm', role: 'pregate-host', owner: 'RES', wake: 'demand-approved', sleep: 'idle-30m', hourlyCostUsd: 4 },
    { id: 'vm-core-1', kind: 'vm', role: 'standby-core', owner: 'RES', wake: 'always-on', sleep: 'never', protected: true, hourlyCostUsd: 4 },
  ];
}

test('RES-READY-POOL: demand -> ready 3, instant lease (0 wait), Pod recycle, rail SHA rebake, 30m idle stop, <=10m VM boot, 0 secret leaks', () => {
  const root = mkdtempSync(join(tmpdir(), 'ready-pool-unit-'));
  dirs.push(root);
  const policy = loadReadyPoolPolicy();
  const specs = baseSpecs();
  const t0 = new Date('2026-12-01T00:00:00.000Z');
  let state: ReadyPoolState = {
    schema: 'ready-pool/v1',
    seq: 0,
    desiredBuildSha: 'sha-1000',
    updatedAt: t0.toISOString(),
    units: specs.map(createPoolUnit),
  };

  // High demand forecasts targetReady >= 3
  const highDemand = { readyPrs: 6, idleHands: 0, reviewWaiting: 4, preCutOrPublish: false };
  expect(forecastReadyTarget(highDemand, policy)).toBe(3);

  const tick1 = reconcileReadyPoolTick(state, highDemand, policy, t0);
  state = tick1.state;
  expect(tick1.targetReady).toBe(3);
  expect(tick1.warmingStarted).toEqual(['pod-1', 'pod-2', 'vm-burst-1']);

  // Virtual clock +8m (<= 10m SLA): all 3 units pass readiness probe (approved VM with pregate host + 2 hand tabs)
  const tReady = new Date(t0.getTime() + 8 * 60_000);
  const secretSentinel = 'sk-super-secret-do-not-leak-99999';
  const events = [...tick1.events];
  for (const unitId of tick1.warmingStarted) {
    const res = applyReadinessProbe(
      state,
      unitId,
      {
        buildSha: 'sha-1000',
        credentials: { fresh: true, provider: 'synthetic', token: secretSentinel, secret: secretSentinel },
        cacheWarm: true,
        approved: true,
        pregateReady: true,
        handTabsReady: 2,
        bootElapsedMin: 8,
      },
      policy,
      tReady,
    );
    expect(res.becameReady).toBe(true);
    expect(res.blockedReason).toBeNull();
    state = res.state;
    events.push(res.event);
  }
  expect(state.units.filter((u) => u.state === 'ready')).toHaveLength(3);

  // Instant lease (prepWaitMs === 0)
  const leased = leaseReadyUnit(state, 'HAND-WORK-1', tReady, { kind: 'pod' });
  expect(leased.leased?.id).toBe('pod-1');
  expect(leased.prepWaitMs).toBe(0);
  state = leased.state;
  events.push(leased.event);

  // Pod release -> draining -> recycled back to ready with fresh check
  const rel = releaseLeasedUnit(state, 'pod-1', new Date(tReady.getTime() + 60_000));
  state = rel.state;
  events.push(rel.event);
  expect(state.units.find((u) => u.id === 'pod-1')?.state).toBe('draining');

  const rec = applyReadinessProbe(
    state,
    'pod-1',
    {
      buildSha: 'sha-1000',
      credentials: { fresh: true },
      cacheWarm: true,
      approved: true,
      pregateReady: true,
      handTabsReady: 2,
      bootElapsedMin: 1,
    },
    policy,
    new Date(tReady.getTime() + 120_000),
  );
  expect(rec.becameReady).toBe(true);
  expect(rec.event.kind).toBe('recycled');
  state = rec.state;
  expect(state.units.find((u) => u.id === 'pod-1')?.recycleCount).toBe(1);

  // Rail SHA change invalidates all ready units -> re-warming -> rebake to sha-2000
  const tSha = new Date(tReady.getTime() + 5 * 60_000);
  const inv = invalidateOnRailShaChange(state, 'sha-2000', tSha);
  expect(inv.invalidated).toEqual(['pod-1', 'pod-2', 'vm-burst-1']);
  state = inv.state;
  events.push(...inv.events);
  // Stale unit cannot be leased while re-warming
  expect(leaseReadyUnit(state, 'HAND-WORK-2', tSha).leased).toBeNull();

  // Rebake completes on sha-2000
  const tRebaked = new Date(tSha.getTime() + 4 * 60_000);
  for (const unitId of inv.invalidated) {
    const r = applyReadinessProbe(
      state,
      unitId,
      {
        buildSha: 'sha-2000',
        credentials: { fresh: true },
        cacheWarm: true,
        approved: true,
        pregateReady: true,
        handTabsReady: 2,
        bootElapsedMin: 4,
      },
      policy,
      tRebaked,
    );
    expect(r.becameReady).toBe(true);
    state = r.state;
    events.push(r.event);
  }
  expect(state.units.filter((u) => u.state === 'ready' && u.buildSha === 'sha-2000')).toHaveLength(3);

  // Idle 30m with zero demand -> all 3 non-protected units stop to cold
  const tIdle30 = new Date(tRebaked.getTime() + 30 * 60_000);
  const idleTick = reconcileReadyPoolTick(
    state,
    { readyPrs: 0, idleHands: 4, reviewWaiting: 0, preCutOrPublish: false },
    policy,
    tIdle30,
  );
  expect(idleTick.stoppedIdle).toEqual(['pod-1', 'pod-2', 'vm-burst-1']);
  state = idleTick.state;
  events.push(...idleTick.events);
  expect(state.units.filter((u) => u.state === 'cold')).toHaveLength(4);

  // Persist & verify 0 credential values leaked to disk
  expect(writeReadyPoolState(root, state, events).ok).toBe(true);
  const stateRaw = readFileSync(readyPoolPaths(root).statePath, 'utf8');
  const eventsRaw = readFileSync(readyPoolPaths(root).eventsPath, 'utf8');
  expect(stateRaw).not.toContain(secretSentinel);
  expect(eventsRaw).not.toContain(secretSentinel);

  const reloaded = readReadyPoolState(root);
  expect(reloaded.ok).toBe(true);
  if (reloaded.ok) expect(reloaded.state.desiredBuildSha).toBe('sha-2000');
});

test('RES-READY-POOL: VM role lint, protected VM unauthorized stop refusal, unapproved/prep-failure refusal, cost cap', () => {
  const policy = loadReadyPoolPolicy();
  const now = new Date('2026-12-01T02:00:00.000Z');
  const badSpecs: VmRoleSpec[] = [
    { id: 'vm-unlabeled', kind: 'vm', owner: '', wake: '', sleep: '', hourlyCostUsd: 4 },
    { id: 'vm-idle-warn', kind: 'vm', role: 'pregate-host', owner: 'RES', wake: 'manual', sleep: 'idle-30m', hourlyCostUsd: 4 },
    { id: 'vm-protected', kind: 'vm', role: 'standby-core', owner: 'RES', wake: 'always', sleep: 'never', protected: true, hourlyCostUsd: 4 },
  ];
  const units = badSpecs.map(createPoolUnit);
  // Make vm-idle-warn ready 20m ago with no work
  units[1] = { ...units[1]!, state: 'ready', readyAtMs: now.getTime() - 20 * 60_000, idleSinceMs: now.getTime() - 20 * 60_000 };
  units[2] = { ...units[2]!, state: 'ready', readyAtMs: now.getTime() - 40 * 60_000, idleSinceMs: now.getTime() - 40 * 60_000 };

  const findings = lintVmRoles(badSpecs, units, now.getTime(), policy);
  expect(findings.some((f) => f.unitId === 'vm-unlabeled' && f.code === 'role-missing' && f.severity === 'error')).toBe(true);
  expect(findings.some((f) => f.unitId === 'vm-unlabeled' && f.code === 'owner-missing')).toBe(true);
  expect(findings.some((f) => f.unitId === 'vm-unlabeled' && f.code === 'wake-missing')).toBe(true);
  expect(findings.some((f) => f.unitId === 'vm-idle-warn' && f.code === 'idle-no-work' && f.severity === 'warn')).toBe(true);

  let state: ReadyPoolState = { schema: 'ready-pool/v1', seq: 1, desiredBuildSha: 'sha-1000', updatedAt: now.toISOString(), units };

  // Unauthorized stop of protected VM is refused fail-closed
  const refusedStop = stopPoolUnit(state, 'vm-protected', now);
  expect(refusedStop.stopped).toBe(false);
  expect(refusedStop.refusedReason).toBe('protected-vm-stop-refused');
  expect(refusedStop.state.units.find((u) => u.id === 'vm-protected')?.state).toBe('ready');

  // Unapproved VM & failed prep (stale creds / >10m SLA / <2 tabs) are refused ready with reason recorded
  const unapproved = applyReadinessProbe(
    state,
    'vm-idle-warn',
    {
      buildSha: 'sha-1000',
      credentials: { fresh: false, token: 'sk-leaked-token-12345678' },
      cacheWarm: true,
      approved: false,
      pregateReady: false,
      handTabsReady: 1,
      bootElapsedMin: 12,
    },
    policy,
    now,
  );
  expect(unapproved.becameReady).toBe(false);
  expect(unapproved.blockedReason).toContain('unapproved');
  expect(unapproved.blockedReason).toContain('cred-stale');
  expect(unapproved.blockedReason).toContain('boot-sla-exceeded');
  expect(unapproved.blockedReason).toContain('pregate-not-ready');
  expect(unapproved.blockedReason).toContain('hand-tabs-short');
  expect(unapproved.blockedReason).not.toContain('sk-leaked-token');

  // Cost cap prevents exceeding maxHourlyCostUsd (12 USD/hr): 2 expensive VMs (8 USD each) -> only 1 starts
  const costlyState: ReadyPoolState = {
    schema: 'ready-pool/v1',
    seq: 1,
    desiredBuildSha: 'sha-1000',
    updatedAt: now.toISOString(),
    units: [
      createPoolUnit({ id: 'vm-cost-1', kind: 'vm', role: 'pregate-host', owner: 'RES', wake: 'demand', sleep: 'idle-30m', hourlyCostUsd: 8 }),
      createPoolUnit({ id: 'vm-cost-2', kind: 'vm', role: 'pregate-host', owner: 'RES', wake: 'demand', sleep: 'idle-30m', hourlyCostUsd: 8 }),
    ],
  };
  const capped = reconcileReadyPoolTick(
    costlyState,
    { readyPrs: 9, idleHands: 0, reviewWaiting: 4, preCutOrPublish: true },
    policy,
    now,
  );
  expect(capped.warmingStarted).toEqual(['vm-cost-1']);
  expect(capped.costCapped).toBe(true);
});
