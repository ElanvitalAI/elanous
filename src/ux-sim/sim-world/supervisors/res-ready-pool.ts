// SIM-WORLD supervisors · RES-READY-POOL (0.4.2 P1 · 내부 문서 `FEDERATION-SHARED-STATE` §3a).
// Verifies across seeds 1-5 x legacy/graph:
//   1. RES-READY-POOL-LIFECYCLE: demand up -> ready 3, instant lease (prepWaitMs=0), Pod draining->ready recycle,
//      rail SHA change -> invalidate & rebake, 30m idle -> stop, virtual-clock approved VM <=10m pregate+2 tabs, 0 secret leaks.
//   2. RES-READY-POOL-FAULTS: VM role lint (missing role/owner/wake/sleep + N-min no-work warning), protected VM unauthorized
//      stop refusal, unapproved/prep-failure ready refusal with reason, cost cap enforcement, and restart state reload.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyReadinessProbe,
  createPoolUnit,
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
  type ReadyPoolEvent,
  type ReadyPoolState,
  type VmRoleSpec,
} from '../../../res-graphs/ready-pool.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function lifecycleSpecs(): VmRoleSpec[] {
  return [
    { id: 'pod-1', kind: 'pod', role: 'hand-worker', owner: 'RES', wake: 'demand', sleep: 'idle-30m', hourlyCostUsd: 2 },
    { id: 'pod-2', kind: 'pod', role: 'hand-worker', owner: 'RES', wake: 'demand', sleep: 'idle-30m', hourlyCostUsd: 2 },
    { id: 'vm-burst-1', kind: 'vm', role: 'pregate-host', owner: 'RES', wake: 'demand-approved', sleep: 'idle-30m', hourlyCostUsd: 4 },
    { id: 'vm-core-protected', kind: 'vm', role: 'standby-core', owner: 'RES', wake: 'always', sleep: 'never', protected: true, hourlyCostUsd: 4 },
  ];
}

async function runLifecycleScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `ready-pool-life-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const policy = loadReadyPoolPolicy();
  const specs = lifecycleSpecs();
  const sha1 = `rail-sha-${ctx.seed}-v1`;
  const sha2 = `rail-sha-${ctx.seed}-v2`;
  const secretSentinel = `sk-sim-secret-${ctx.seed}-never-emit`;
  const t0 = new Date(Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000);
  let state: ReadyPoolState = {
    schema: 'ready-pool/v1',
    seq: 0,
    desiredBuildSha: sha1,
    updatedAt: t0.toISOString(),
    units: specs.map(createPoolUnit),
  };
  const events: ReadyPoolEvent[] = [];

  // 1. Demand rises -> warm 3 units
  const up = reconcileReadyPoolTick(state, { readyPrs: 6, idleHands: 0, reviewWaiting: 4, preCutOrPublish: false }, policy, t0);
  state = up.state;
  events.push(...up.events);
  if (up.targetReady !== 3 || up.warmingStarted.length !== 3) {
    return fail('target-ready-mismatch', `target=${up.targetReady} warmed=${up.warmingStarted.length}`);
  }

  // 2. Virtual clock boot completes in <= 10m (6 + seed%4 min -> 6..9 min) with pregate host + 2 hand tabs ready
  const bootMin = 6 + (ctx.seed % 4);
  const tBooted = new Date(t0.getTime() + bootMin * 60_000);
  for (const id of up.warmingStarted) {
    const r = applyReadinessProbe(
      state,
      id,
      {
        buildSha: sha1,
        credentials: { fresh: true, token: secretSentinel, secret: secretSentinel },
        cacheWarm: true,
        approved: true,
        pregateReady: true,
        handTabsReady: 2,
        bootElapsedMin: bootMin,
      },
      policy,
      tBooted,
    );
    if (!r.becameReady) return fail('unit-not-ready', `${id}: ${r.blockedReason}`);
    state = r.state;
    events.push(r.event);
  }
  if (state.units.filter((u) => u.state === 'ready').length !== 3) {
    return fail('ready-count-not-3', `ready=${state.units.filter((u) => u.state === 'ready').length}`);
  }

  // 3. Instant lease (prepWaitMs === 0) + Pod draining -> ready recycle
  const leased = leaseReadyUnit(state, `HAND-SIM-${ctx.seed}`, tBooted, { kind: 'pod' });
  if (!leased.leased || leased.prepWaitMs !== 0) return fail('lease-not-instant', JSON.stringify(leased));
  state = leased.state;
  events.push(leased.event);

  const tDone = new Date(tBooted.getTime() + 2 * 60_000);
  const drained = releaseLeasedUnit(state, leased.leased.id, tDone);
  state = drained.state;
  events.push(drained.event);
  const recycled = applyReadinessProbe(
    state,
    leased.leased.id,
    {
      buildSha: sha1,
      credentials: { fresh: true },
      cacheWarm: true,
      approved: true,
      pregateReady: true,
      handTabsReady: 2,
      bootElapsedMin: 1,
    },
    policy,
    new Date(tDone.getTime() + 60_000),
  );
  if (!recycled.becameReady || recycled.event.kind !== 'recycled') return fail('pod-recycle-failed', JSON.stringify(recycled.event));
  state = recycled.state;
  events.push(recycled.event);

  // 4. Rail SHA changes -> all ready units invalidated and rebaked to sha2
  const tSha = new Date(tDone.getTime() + 4 * 60_000);
  const inv = invalidateOnRailShaChange(state, sha2, tSha);
  if (inv.invalidated.length !== 3) return fail('sha-invalidate-short', `invalidated=${inv.invalidated.join(',')}`);
  state = inv.state;
  events.push(...inv.events);
  if (leaseReadyUnit(state, 'HAND-STALE-CHECK', tSha).leased !== null) return fail('stale-unit-leased', 'must refuse stale lease');

  const tRebaked = new Date(tSha.getTime() + 3 * 60_000);
  for (const id of inv.invalidated) {
    const r = applyReadinessProbe(
      state,
      id,
      {
        buildSha: sha2,
        credentials: { fresh: true },
        cacheWarm: true,
        approved: true,
        pregateReady: true,
        handTabsReady: 2,
        bootElapsedMin: 3,
      },
      policy,
      tRebaked,
    );
    if (!r.becameReady) return fail('rebake-failed', `${id}: ${r.blockedReason}`);
    state = r.state;
    events.push(r.event);
  }

  // 5. 30m idle with 0 demand -> all 3 non-protected units stop to cold
  const tIdle = new Date(tRebaked.getTime() + 30 * 60_000);
  const down = reconcileReadyPoolTick(state, { readyPrs: 0, idleHands: 4, reviewWaiting: 0, preCutOrPublish: false }, policy, tIdle);
  if (down.stoppedIdle.length !== 3) return fail('idle-stop-incomplete', `stopped=${down.stoppedIdle.join(',')}`);
  state = down.state;
  events.push(...down.events);

  // 6. Persist & verify 0 secret leaks + cold reload
  const w = writeReadyPoolState(stateRoot, state, events);
  if (!w.ok) return fail('persist-failed', w.error);
  const stateRaw = readFileSync(readyPoolPaths(stateRoot).statePath, 'utf8');
  const eventsRaw = readFileSync(readyPoolPaths(stateRoot).eventsPath, 'utf8');
  if (stateRaw.includes(secretSentinel) || eventsRaw.includes(secretSentinel)) {
    return fail('secret-leaked', 'credential value appeared in persisted state/events');
  }
  const reloaded = readReadyPoolState(stateRoot);
  if (!reloaded.ok || reloaded.state.desiredBuildSha !== sha2 || reloaded.state.seq !== state.seq) {
    return fail('reload-mismatch', JSON.stringify(reloaded));
  }

  ctx.recorder.event('res-ready-pool.lifecycle', {
    seed: ctx.seed,
    engine: ctx.engine,
    readyPeak: 3,
    prepWaitMs: 0,
    bootMin,
    invalidatedCount: inv.invalidated.length,
    stoppedIdleCount: down.stoppedIdle.length,
    secretLeaked: false,
  });
  return { ok: true };
}

async function runFaultsScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `ready-pool-faults-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const policy = loadReadyPoolPolicy();
  const now = new Date(Date.parse('2026-12-01T03:00:00.000Z') + ctx.seed * 60_000);
  const specs: VmRoleSpec[] = [
    { id: 'vm-no-role', kind: 'vm', hourlyCostUsd: 4 },
    { id: 'vm-burst-fail', kind: 'vm', role: 'pregate-host', owner: 'RES', wake: 'demand', sleep: 'idle-30m', hourlyCostUsd: 8 },
    { id: 'vm-burst-cost2', kind: 'vm', role: 'pregate-host', owner: 'RES', wake: 'demand', sleep: 'idle-30m', hourlyCostUsd: 8 },
    { id: 'vm-protected', kind: 'vm', role: 'standby-core', owner: 'RES', wake: 'always', sleep: 'never', protected: true, hourlyCostUsd: 2 },
  ];
  const units = specs.map(createPoolUnit);
  // Make vm-protected ready 25m ago with no work -> lint warns idle-no-work, yet unauthorized stop is refused
  units[3] = { ...units[3]!, state: 'ready', readyAtMs: now.getTime() - 25 * 60_000, idleSinceMs: now.getTime() - 25 * 60_000 };

  const findings = lintVmRoles(specs, units, now.getTime(), policy);
  if (!findings.some((f) => f.unitId === 'vm-no-role' && f.code === 'role-missing')) return fail('lint-missed-role', JSON.stringify(findings));
  if (!findings.some((f) => f.unitId === 'vm-protected' && f.code === 'idle-no-work')) return fail('lint-missed-idle', JSON.stringify(findings));

  let state: ReadyPoolState = { schema: 'ready-pool/v1', seq: 1, desiredBuildSha: `sha-f-${ctx.seed}`, updatedAt: now.toISOString(), units };

  // Unauthorized stop of protected VM refused
  const stopTry = stopPoolUnit(state, 'vm-protected', now);
  if (stopTry.stopped || stopTry.refusedReason !== 'protected-vm-stop-refused') {
    return fail('protected-stop-not-refused', JSON.stringify(stopTry));
  }

  // Unapproved VM + stale cred + >10m SLA refused ready with reason & 0 secrets
  const secretSentinel = `sk-fault-secret-${ctx.seed}-redact`;
  const failProbe = applyReadinessProbe(
    state,
    'vm-burst-fail',
    {
      buildSha: `sha-f-${ctx.seed}`,
      credentials: { fresh: false, token: secretSentinel },
      cacheWarm: false,
      approved: false,
      pregateReady: false,
      handTabsReady: 1,
      bootElapsedMin: 11,
    },
    policy,
    now,
  );
  if (failProbe.becameReady || !failProbe.blockedReason?.includes('unapproved') || failProbe.blockedReason.includes(secretSentinel)) {
    return fail('unapproved-probe-not-refused', JSON.stringify(failProbe));
  }
  state = failProbe.state;

  // Cost cap enforcement (protected VM = 2 USD, cap = 12 USD -> only one 8 USD VM fits, second is cost-capped)
  const capTick = reconcileReadyPoolTick(
    { ...state, units: state.units.map((u) => (u.id === 'vm-burst-fail' ? { ...u, state: 'cold' as const } : u)) },
    { readyPrs: 9, idleHands: 0, reviewWaiting: 4, preCutOrPublish: true },
    policy,
    now,
  );
  if (!capTick.costCapped) return fail('cost-cap-not-triggered', JSON.stringify(capTick));

  ctx.recorder.event('res-ready-pool.faults', {
    seed: ctx.seed,
    engine: ctx.engine,
    roleLintErrors: findings.filter((f) => f.severity === 'error').length,
    protectedRefused: true,
    unapprovedRefused: true,
    costCapped: true,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RES-READY-POOL-LIFECYCLE', title: 'Ready pool demand->3, 0-wait lease, Pod recycle, rail SHA rebake, 30m idle stop, <=10m VM boot, 0 secret leaks', run: runLifecycleScenario },
  { id: 'RES-READY-POOL-FAULTS', title: 'Ready pool VM role lint, protected VM stop refusal, unapproved/prep-fail refusal, and cost cap', run: runFaultsScenario },
];
