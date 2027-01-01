// 1 January 2027, 07:56–08:25: 27 new goals ended «refused three times … capsule launch path disabled». The draw gave a small share of goals to
// capsules (yield.capsule_share), and the start still asked the older value (yield.exploration_share, 0) and refused each of them. The real
// `place` node with its real start, made-up servers and goals.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const id = 'NO-GOAL-IS-DRAWN-FOR-A-STOPPED-BODY', GOALS = 12;

async function place(root: string, explorationShare: number, goalCount = GOALS) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'), at = '2027-01-01T00:00:00.000Z', loaded = loadFleetConductorPolicy();
  mkdirSync(dir, { recursive: true });
  const goals: Record<string, GoalRow> = Object.fromEntries(Array.from({ length: goalCount }, (_, i) => [`CELL-${i}`, { id: `CELL-${i}`, title: `CELL-${i}`, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal',
    done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: `Implement CELL-${i}; push; open a draft PR.` } as GoalRow]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: { local: false, spot: false } }));
  let capsules = 0, missions = 0;
  const ports = {
    prView: () => null, hosts: () => Array.from({ length: GOALS }, (_, i) => `server-${i}`), preemptible: () => false,
    missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: true, relayEnabled: loaded.yield.missionRelay, relayUrl: null }),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host: string, _batch: string, rows: unknown[]) => { capsules += rows.length; return { ok: true, detail: 'started' }; },
    launchMission: () => { missions++; return { ok: true, id: `sim-mission-${missions}` }; },
  } as unknown as ConductorPorts;
  const deps: ConductorDeps = { dir, now: new Date(at), runId: 'sim', ports, deferLaunch: true,
    policy: { ...loaded, yield: { ...loaded.yield, explorationShare, capsuleShare: 0.02, forcedCapsule: false } } };
  await runConductorNode('place', deps);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind: string; detail?: string });
  return { capsules, missions, refused: events.filter(e => e.kind === 'launch-failed').map(e => e.detail), attempts: Object.values(readLedger(deps).goals).reduce((sum, g) => sum + g.attempts, 0) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'While capsules are stopped the first goal of a kind starts as a mission in the first round',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, name);
    const one = await place(root('one'), 0, 1), many = await place(root('many'), 0), open = await place(root('open'), 0.05);
    const checks = {
      theFirstOfItsKindIsAMission: one.missions === 1 && one.capsules === 0,
      allInTheFirstRound: many.missions === GOALS && many.capsules === 0,
      nothingIsRefused: [one, many, open].every(p => p.refused.length === 0 && p.attempts === 0),
      control: open.capsules === 1 && open.missions === GOALS - 1,
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, diff: `${failed.join(', ')} · ${JSON.stringify({ one, many, open })}` } : { ok: true };
  },
}];
