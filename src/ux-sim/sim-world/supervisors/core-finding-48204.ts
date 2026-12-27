// CORE-FINDING-48204 — Grouped policies preserve full supervisor reservation after forced starts without weakening force_max
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { finishLaunch, listLaunches, parseRunTimeoutPolicy, recentForcedStarts, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const MINUTE = 60_000;

// Independent literals for the shipped policy (graphs/policies/trigger-registry.yaml).
const EXPECTED_MAX = 16;
const EXPECTED_SUPERVISOR_MAX = 10;
const EXPECTED_ORDINARY_SHARE = 6;
const EXPECTED_FORCE_MAX = 2;
const EXPECTED_STARVED_AFTER = 3;
const EXPECTED_INITIAL_SUPERVISORS = 8;
const EXPECTED_REMAINING_SUPERVISORS = 2;
const EXPECTED_TOTAL_WINDOW_STARTS = 18;

function loadShippedGroupedPolicy(): RunTimeoutPolicy {
  return parseRunTimeoutPolicy(readFileSync(join(repo, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
}

async function runScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadShippedGroupedPolicy();
  if (!policy.startRate?.groups) {
    return simWorldFailure('shipped policy must enable start_rate.group_budget', 'missing-groups');
  }

  const root = join(ctx.universeRoot, 'run');
  const stateRoot = join(root, 'state');
  mkdirSync(join(root, 'graphs/triggers'), { recursive: true });

  // Seeds 1..3 test distinct 10-minute offsets.
  const t0 = Date.parse('2026-12-19T04:00:00Z') + (ctx.seed - 1) * 10 * MINUTE;
  let clock = t0 - 4 * MINUTE;
  let pid = 5000;

  const db = openTriggerRegistry(stateRoot);
  const deps: TriggerTickDeps = {
    now: () => new Date(clock),
    vars: { stateRoot, seatState: stateRoot },
    runGraph: async () => { throw new Error('expected detached launch'); },
    postCard: async () => 'card',
    scheduleAction: async () => {},
    launcher: {
      root,
      timeouts: policy,
      alive: () => true,
      stop: () => 'stopped',
      load: () => ({ load1: 0, ncpu: 18 }),
      start: async () => ({ pid: pid++, pidStartedAt: new Date(clock).toISOString() }),
    },
  };

  const reg = (graphId: string, owner: string, group?: string) => {
    const file = `graphs/triggers/${graphId}.yaml`;
    writeFileSync(join(root, file), `graph_id: ${graphId}\n`);
    registerTrigger(db, {
      graphId,
      file,
      owner,
      group,
      cron: '* * * * *',
      timeZone: 'UTC',
      goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` },
      goalDeadlineMin: policy.defaultSec / 60,
      maxAttempts: 3,
      backoffSec: [policy.deferSec],
      cutoverAfter: 0,
      staleAfterMin: policy.defaultSec / 60,
    }, { now: new Date(t0 - 10 * MINUTE), packageRoot: root });
  };

  const ordinaryIds = Array.from({ length: EXPECTED_ORDINARY_SHARE }, (_, i) => `sim-ord-${i}`);
  const starvedIds = Array.from({ length: EXPECTED_FORCE_MAX + 1 }, (_, i) => `sim-starved-${i}`);

  const prioritySups = [...(policy.startRate.priorityReserve ?? [])].slice(0, 3);
  const capacitySet = new Set(policy.startRate.capacityReserve ?? []);
  const yieldLastSet = new Set(policy.reserve?.yieldLast?.graphs ?? []);
  const prioritySet = new Set(prioritySups);
  const nonPrioritySups = (policy.reserve?.graphs ?? [])
    .filter(id => !prioritySet.has(id) && !capacitySet.has(id) && !yieldLastSet.has(id))
    .slice(0, EXPECTED_SUPERVISOR_MAX - prioritySups.length);
  const supervisorIds = [...nonPrioritySups, ...prioritySups];

  if (supervisorIds.length !== EXPECTED_SUPERVISOR_MAX) {
    return simWorldFailure(`expected ${EXPECTED_SUPERVISOR_MAX} supervisor graphs, got ${supervisorIds.length}`, 'setup-supervisors');
  }

  try {
    // Distinct groups so group_budget never blocks ordinary or starved triggers.
    ordinaryIds.forEach((id, i) => reg(id, `GRP-${Math.floor(i / 2)}`));
    starvedIds.forEach((id, i) => reg(id, `STARVED-${i}`));
    supervisorIds.forEach(id => reg(id, 'OP'));

    // Build starved_after = 3 cap-deferred windows for starvedIds across 3 prior minutes.
    for (let step = 0; step < EXPECTED_STARVED_AFTER; step++) {
      clock = t0 - (EXPECTED_STARVED_AFTER - step) * MINUTE;
      for (const id of ordinaryIds) await tickTriggers(db, deps, { only: id });
      for (const id of starvedIds) await tickTriggers(db, deps, { only: id });
      const doneAt = new Date(clock + 1000).toISOString();
      for (const row of listLaunches(db)) {
        if (row.status === 'running') finishLaunch(db, row.runId, 'done', doneAt);
      }
    }

    // Target window at t0: previous window's starts have expired (> 60s ago).
    clock = t0;
    const windowStartIso = new Date(t0 - policy.startRate.windowSec * 1000).toISOString();

    // 1. 6 normal ordinary starts (finish them as short runs so open-slot hq_max does not mask start_rate).
    const normalEvents = [];
    for (const id of ordinaryIds) normalEvents.push(...await tickTriggers(db, deps, { only: id }));
    const normalStarts = normalEvents.filter(e => e.event === 'launched').length;
    for (const row of listLaunches(db)) {
      if (row.status === 'running') finishLaunch(db, row.runId, 'done', new Date(clock + 100).toISOString());
    }

    // 2. 3 starved ordinary triggers tick: first 2 force-start (force_max = 2), 3rd must defer.
    const forcedEvents = [];
    for (const id of starvedIds) {
      forcedEvents.push(...await tickTriggers(db, deps, { only: id }));
      for (const row of listLaunches(db)) {
        if (row.status === 'running') finishLaunch(db, row.runId, 'done', new Date(clock + 100).toISOString());
      }
    }
    const forcedStarts = forcedEvents.filter(e => e.event === 'launched').length;
    const forcedCountInDb = recentForcedStarts(db, clock, policy.startRate.windowSec);
    const thirdStarvedDeferred = forcedEvents.some(e => e.graphId === starvedIds[2] && e.event === 'deferred' && String(e.detail).includes('start_rate'));

    // 3. First 8 supervisor starts (n reaches 6 + 2 + 8 = 16 = max).
    const firstSupEvents = [];
    for (const id of supervisorIds.slice(0, EXPECTED_INITIAL_SUPERVISORS)) {
      firstSupEvents.push(...await tickTriggers(db, deps, { only: id }));
    }
    const initialSupStarts = firstSupEvents.filter(e => e.event === 'launched').length;

    // 4. Remaining 2 of 10 reserved supervisor starts via real tickTriggers full pass.
    const remainingSupEvents = await tickTriggers(db, deps);
    const remainingSupIds = supervisorIds.slice(EXPECTED_INITIAL_SUPERVISORS);
    const remainingSupStarts = remainingSupEvents.filter(e => e.event === 'launched' && remainingSupIds.includes(e.graphId)).length;
    const remainingSupDeferred = remainingSupEvents
      .filter(e => e.event === 'deferred' && remainingSupIds.includes(e.graphId))
      .map(e => `${e.graphId}: ${e.detail}`);

    const windowLaunches = listLaunches(db).filter(r => r.startedAt > windowStartIso);
    const totalSupStarts = windowLaunches.filter(r => supervisorIds.includes(r.graphId)).length;

    ctx.recorder.event('core-finding-48204', {
      normalStarts,
      forcedStarts,
      forcedCountInDb,
      thirdStarvedDeferred,
      initialSupStarts,
      remainingSupStarts,
      remainingSupDeferred,
      totalSupStarts,
      totalWindowStarts: windowLaunches.length,
    });
    ctx.recorder.event('simkit.metric', {
      tasks: 4,
      completed: Number(normalStarts === EXPECTED_ORDINARY_SHARE)
        + Number(forcedStarts === EXPECTED_FORCE_MAX && forcedCountInDb === EXPECTED_FORCE_MAX && thirdStarvedDeferred)
        + Number(initialSupStarts === EXPECTED_INITIAL_SUPERVISORS)
        + Number(remainingSupStarts === EXPECTED_REMAINING_SUPERVISORS && totalSupStarts === EXPECTED_SUPERVISOR_MAX),
    });

    if (normalStarts !== EXPECTED_ORDINARY_SHARE) {
      return simWorldFailure(`expected ${EXPECTED_ORDINARY_SHARE} normal starts, got ${normalStarts}`, 'normal-starts');
    }
    if (forcedStarts !== EXPECTED_FORCE_MAX || forcedCountInDb !== EXPECTED_FORCE_MAX || !thirdStarvedDeferred) {
      return simWorldFailure(
        `force_max=${EXPECTED_FORCE_MAX} check failed: forcedStarts=${forcedStarts}, forcedCountInDb=${forcedCountInDb}, thirdStarvedDeferred=${thirdStarvedDeferred}`,
        'force-max',
      );
    }
    if (initialSupStarts !== EXPECTED_INITIAL_SUPERVISORS) {
      return simWorldFailure(`expected ${EXPECTED_INITIAL_SUPERVISORS} initial supervisor starts, got ${initialSupStarts}`, 'initial-supervisors');
    }
    if (remainingSupStarts !== EXPECTED_REMAINING_SUPERVISORS || totalSupStarts !== EXPECTED_SUPERVISOR_MAX || windowLaunches.length !== EXPECTED_TOTAL_WINDOW_STARTS) {
      return simWorldFailure(
        `remaining supervisor reservation blocked at n=${EXPECTED_MAX}: remainingSupStarts=${remainingSupStarts}/${EXPECTED_REMAINING_SUPERVISORS}, totalSupStarts=${totalSupStarts}/${EXPECTED_SUPERVISOR_MAX}, windowLaunches=${windowLaunches.length}/${EXPECTED_TOTAL_WINDOW_STARTS}, deferred=${JSON.stringify(remainingSupDeferred)}`,
        'supervisor-reservation-blocked',
      );
    }
    return { ok: true };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-48204',
    title: 'Grouped policies preserve full supervisor reservation after forced starts without weakening force_max',
    run: runScenario,
  },
];
