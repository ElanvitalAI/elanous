import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyClock, guardAutoscale, loadVmAutoscalePolicy } from '../../../res-graphs/vm-autoscale.js';
import { nodeDecide, nodeFacts, nodeGuard, nodeLaunch } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldScenarios as legacy } from '../fleet/m4-spot-stage-supply.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const stage = { cap: 8, localRoom: 5, signalAgeMin: 0, blocked: 'host-room', kpi: { waitPerSlot: 5 } };
const stageSlots = () => ({ stages: { land: stage } });
const launches = (world: ReturnType<typeof spotWorld>) => world.calls.filter(call => call.startsWith('launch:')).length;

async function pressureWindow(root: string, measured = true) {
  const world = spotWorld(root, measured ? { stageSlots } : {});
  const clock = emptyClock();
  const policy = loadVmAutoscalePolicy();
  const ticks = [];
  try {
    const dir = join(world.root, 'vm-autoscale');
    mkdirSync(dir, { recursive: true });
    for (const delta of [0, 9, 1]) {
      world.tick(delta);
      const ts = world.now.toISOString();
      const observation = guardAutoscale({
        at: ts, snapshotAt: ts, stageSlotsAt: ts, vms: [], hosts: [], leases: [], monthSpendUsd: 0, startRates: {},
        stages: [{ stage: 'land', blocked: stage.blocked, waitPerSlot: stage.kpi.waitPerSlot }],
      }, clock, policy, world.now, { cloudState: () => null, stopGuard: () => ({ ok: false, line: 'no VMs' }) });
      writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ ts, ...observation }));
      await world.walk('guardian-spot-workers');
      ticks.push([observation.pressure.on, observation.pressure.sustained, launches(world)]);
    }
    return ticks;
  } finally { world.restoreEnv(); }
}

async function boundedWave(root: string, maxWorkers: number, quota: number) {
  const world = spotWorld(root, { stageSlots, quotaAvailable: () => quota });
  try {
    world.setPressure(true);
    const base = world.deps();
    const deps = { ...base, policy: { ...base.policy, fleet: { ...base.policy.fleet, maxWorkers } } };
    await nodeFacts(deps);
    nodeGuard(deps);
    if ((await nodeDecide(deps)).outcome === 'launch') await nodeLaunch(deps);
    return launches(world);
  } finally { world.restoreEnv(); }
}

async function idleExpansion(root: string) {
  const world = spotWorld(root);
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    const outcomes = [];
    for (const delta of [0, 15, 15]) {
      world.tick(delta);
      world.setPressure(true);
      const deps = { ...world.deps(), deskRunning: () => ({}) };
      await nodeFacts(deps);
      outcomes.push(nodeGuard(deps).allowed);
    }
    return outcomes;
  } finally { world.restoreEnv(); }
}

async function refusedDesk(root: string) {
  const at = '2026-12-15T01:00:00Z';
  const world = spotWorld(root, { now: new Date(at), deskRows: () => [
    { v: 1, id: 'ask', type: 'request', at, by: 'GATE-DESK', why: 'wait over target', kind: 'scale-up', lane: 'test-run',
      slots: 4, ttlMin: 10, expiresAt: '2026-12-15T01:10:00Z',
      reason: { queued: 20, oldestAgeMin: 30, estMin: 2, targetMin: 10, running: 0, room: 0, needSlots: 4 } },
    { v: 1, id: 'answer', type: 'response', at, by: 'GUARDIAN', why: 'no hosts', requestId: 'ask', requestKind: 'scale-up',
      lane: 'test-run', decision: 'refused', grantedSlots: 0, hosts: [], leaseIds: [], costEstKrw: 0 },
  ] });
  try {
    world.setPressure(false);
    await world.walk('guardian-spot-workers');
    return launches(world);
  } finally { world.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RESOURCE-LADDER-STAGE-SCENES',
  title: 'A measured stage shortfall is bought at once and only once, unexplained pressure has to last',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, name);
    const ticks = await pressureWindow(root('window')), unmeasured = await pressureWindow(root('unmeasured'), false);
    const edges = { desk: await refusedDesk(root('desk')), maxWorkers: await boundedWave(root('max'), 2, 80),
      quota: await boundedWave(root('quota'), 5, 8), idle: await idleExpansion(root('idle')) };
    // Replay the original assertions, including daily/monthly cards and idle retirement.
    const passed = [];
    for (const scene of legacy) {
      const result = await scene.run({ ...ctx, scenarioId: scene.id, universeRoot: root(scene.id) });
      if (!result.ok) return simWorldFailure(`${scene.id}: ${result.diff}`);
      passed.push(scene.id);
    }
    const observed = { ticks, unmeasured, edges, passed: passed.sort() };
    // A shortfall a stage measured is bought whole in the first round and never a second time (SPOTS-ARE-READY-BEFORE-THE-WORK).
    // Pressure that no stage explains still has to last before one server is bought.
    const expected = { ticks: [[true, false, 3], [true, false, 3], [true, true, 3]], unmeasured: [[true, false, 0], [true, false, 0], [true, true, 1]],
      edges: { desk: 2, maxWorkers: 2, quota: 1, idle: [['launch:-'], ['launch:-'], []] },
      passed: ['M4-SPOT-BUDGET-CARD', 'M4-SPOT-LOCAL-FIRST', 'M4-SPOT-RECLAIM-7', 'M4-SPOT-RELAUNCH-AFTER-RECLAIM', 'M4-SPOT-STAGE-SHORTFALL'] };
    ctx.recorder.event('resource-ladder.stage-scenes', { observed, expected });
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true }
      : simWorldFailure(`expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  },
}];
