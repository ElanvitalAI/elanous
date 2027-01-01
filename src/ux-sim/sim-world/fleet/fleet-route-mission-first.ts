// FLEET-ROUTE-MISSION-FIRST (OP 12-13 · 48 h fleet-conductor ledger: a goal sent as a capsule only because its host had no mission
// door made a PR 2–3 % of the time; the same goals as missions 38–63 %). Scene: one batch of the same goals on the same hosts —
// door hosts and door-less hosts — under the live policy and under the revert (forced_capsule true ⊕ exploration 0.15).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodePlace, readLedger,
  type ConductorDeps, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import type { FleetConductorPolicy } from '../../../kit/fleet-conductor/index.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FLEET-ROUTE-MISSION-FIRST';
const DOOR_HOSTS = 20;
const DOORLESS_HOSTS = 10;
const GOALS = 30;

interface Placement { missionGoals: number; capsuleGoals: number; doorlessCapsuleGoals: number; waiting: number; attemptsSpent: number; held: number }

function place(root: string, policy: FleetConductorPolicy, withAsk = false): Placement {
  const dir = join(root, 'conductor');
  mkdirSync(dir, { recursive: true });
  const at = '2026-12-13T00:00:00.000Z';
  const goals: Record<string, GoalRow> = {};
  for (let i = 0; i < GOALS; i++) {
    const goalId = `CELL-${i}`;
    goals[goalId] = { id: goalId, title: goalId, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal',
      done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: `Implement ${goalId}; push; open a draft PR.` };
  }
  // a mixed queue (#45913 r1): an ask planned on a door-less host, queued after the ordinary goals
  if (withAsk) goals['ASK-0'] = { ...goals['CELL-0']!, id: 'ASK-0', title: 'ASK-0', at: '2026-12-13T00:00:01.000Z', askRunId: 'sim-ask', askHost: 'doorless-0' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  // the execution node's plan for this run: implement goals prefer the mission path (measured yield)
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: { local: false, spot: false } }));
  const hosts = [
    ...Array.from({ length: DOOR_HOSTS }, (_, i) => `door-${i}`),
    ...Array.from({ length: DOORLESS_HOSTS }, (_, i) => `doorless-${i}`),
  ];
  let missionGoals = 0;
  let capsuleGoals = 0;
  let doorlessCapsuleGoals = 0;
  const unexpected = () => { throw new Error('Unexpected conductor port in the placement scene'); };
  const ports = {
    boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
    readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
    prView: () => null,
    hosts: () => hosts,
    preemptible: () => false,
    // a door-less host = its capability probe fails (12-11→12-13: probe failed · relay lease renewal failed · CLI without relay)
    missionAvailable: (host: string) => {
      if (host.startsWith('doorless-')) throw new Error('SSH failed');
      return missionDoorFor({ nativeLogin: true, relayCli: true, relayEnabled: policy.yield.missionRelay, relayUrl: null });
    },
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, _batch: string, rows: unknown[]) => {
      capsuleGoals += rows.length;
      if (host.startsWith('doorless-')) doorlessCapsuleGoals += rows.length;
      return { ok: true, detail: 'started' };
    },
    launchMission: () => { missionGoals++; return { ok: true, id: 'sim-mission' }; },
  } as unknown as ConductorPorts;
  const deps: ConductorDeps = { dir, now: new Date(at), policy, ports, runId: 'sim' };
  nodePlace(deps);
  const after = Object.values(readLedger(deps).goals);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const held = events.filter(e => e.kind === 'execution-inspector' && typeof e.why === 'string' && e.why.startsWith('forced capsule off'))
    .reduce((sum, e) => sum + Number(e.held ?? 0), 0);
  return {
    missionGoals, capsuleGoals, doorlessCapsuleGoals,
    waiting: after.filter(g => g.status === 'verified').length,
    attemptsSpent: after.reduce((sum, g) => sum + g.attempts, 0),
    held,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Fleet routes goals to the mission path first — door-less hosts wait instead of capsules',
  async run(ctx) {
    const loaded = loadFleetConductorPolicy();
    ctx.recorder.step('Place one batch of the same goals under the live policy');
    // The draw is measured with the switch open; the shipped policy keeps it closed (exploration_share 0) and draws no capsule at all.
    const drawing = { ...loaded, yield: { ...loaded.yield, explorationShare: 0.05 } };
    const shipped = place(join(ctx.universeRoot, 'shipped'), loaded);
    const live = place(join(ctx.universeRoot, 'live'), drawing);
    ctx.recorder.step('Place the same batch under the revert (forced_capsule true · exploration 0.15)');
    const reverted = place(join(ctx.universeRoot, 'revert'),
      { ...loaded, yield: { ...loaded.yield, forcedCapsule: true, capsuleShare: 0.15 } });
    ctx.recorder.step('Place the same batch plus an ask planned on a door-less host (mixed queue)');
    const mixed = place(join(ctx.universeRoot, 'mixed'), drawing, true);
    const share = (p: Placement): number => p.missionGoals / (p.missionGoals + p.capsuleGoals);
    const checks = {
      livePolicy: loaded.yield.forcedCapsule === false && loaded.yield.capsuleShare === 0.05,
      shippedDrawsNone: loaded.yield.explorationShare === 0 && shipped.missionGoals === 20 && shipped.capsuleGoals === 0 && shipped.waiting === 10,
      // 20 door hosts: 1 exploration capsule (1 in 20) + 19 missions · 10 door-less hosts: nothing placed
      liveMissionFirst: live.missionGoals === 19 && live.capsuleGoals === 1 && live.doorlessCapsuleGoals === 0 && share(live) === 0.95,
      liveDoorlessWait: live.waiting === 10 && live.held >= 10,
      // the ask still runs alone as a capsule on its planned door-less host; the ordinary goals there keep waiting
      mixedAskRuns: mixed.missionGoals === 19 && mixed.doorlessCapsuleGoals === 1 && mixed.capsuleGoals === 2 && mixed.waiting === 10,
      // the revert puts the waiting goals back on door-less capsules
      revertCapsules: reverted.doorlessCapsuleGoals > 0 && reverted.waiting === 0 && share(reverted) < share(live),
    };
    ctx.recorder.event('fleet.route-mission-first', { checks, live, reverted, mixed, liveShare: share(live), revertShare: share(reverted) });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, diff: `Mission-first routing checks failed: ${failed.join(', ')} · live=${JSON.stringify(live)} · revert=${JSON.stringify(reverted)}` } : { ok: true };
  },
}];
