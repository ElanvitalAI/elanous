// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) N/A.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotPolicy, nodeFacts, relayRoomOf, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

/** 12-22 13:37: HQ load per core, the hand queue the guardian counted, the fleet's own waiting goals. */
export const TODAY = { load: 2.74, hands: 2666, waiting: 834, relayFree: 5 };
type Case = { load?: number; direct?: boolean; placeable?: number; placeableRepairs?: number; countAgeMin?: number };

/** The product demand forecast of the implementation lane for one HQ state. */
export async function fleetDemand(root: string, c: Case = {}) {
  const dir = join(root, 'conductor');
  mkdirSync(dir, { recursive: true });
  const loadMax = loadSpotPolicy().demand.relayHqLoadPerCpuMax;
  const world = spotWorld(join(root, 'spots'), {
    conductorDir: dir, launchHosts: () => [],
    relayRoom: async () => relayRoomOf({ loadPerCpu: c.load ?? TODAY.load, loadMax, direct: c.direct ?? false, relay: { slots: TODAY.relayFree } }),
    stageSlots: () => ({ stages: { impl: { queueDepth: TODAY.hands, localRoom: 0, fleetRoom: 0 } } }) as StageSlots,
  });
  try {
    const at = world.now.toISOString();
    const goals = Object.fromEntries(Array.from({ length: TODAY.waiting }, (_, i) => [`CELL-${i}`, { id: `CELL-${i}`, kind: 'implement', status: 'verified', at, triedHosts: [] } as unknown as GoalRow]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    if (c.placeable !== undefined) writeFileSync(join(dir, 'place-stuck.json'), JSON.stringify({ at: new Date(+world.now - (c.countAgeMin ?? 0) * 60_000).toISOString(), ids: [], placeable: c.placeable, placeableRepairs: c.placeableRepairs ?? 0 }));
    await nodeFacts(world.deps());
    const plan = JSON.parse(readFileSync(join(world.root, 'spot-workers/facts.json'), 'utf8')).demand.plan as Array<{ stage: string; forecast: number; servable: number; reason?: string }>;
    const row = plan.find(r => r.stage === 'impl');
    return row ? [row.forecast, row.servable, row.reason ?? null] : null;
  } finally { world.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-DEMAND-ONE-COUNT-PROOF',
  title: 'A busy HQ sends fleet work out: demand is the fleet count, and HQ load holds only relayed brains above a hard line',
  async run(ctx) {
    const over = loadSpotPolicy().demand.relayHqLoadPerCpuMax;
    const run = (name: string, c: Case) => fleetDemand(join(ctx.universeRoot, name), c);
    const got = { today: await run('today', {}), direct: await run('direct', { direct: true }), relayOver: await run('over', { load: over }), directOver: await run('direct-over', { load: over, direct: true }),
      placeable: await run('placeable', { direct: true, placeable: 30, placeableRepairs: 4 }), none: await run('none', { direct: true, placeable: 0 }), stale: await run('stale', { direct: true, placeable: 0, countAgeMin: 60 }) };
    const n = TODAY.waiting;
    const want = { today: [n, TODAY.relayFree, 'Relay capacity'], direct: [n, n, null], relayOver: [n, 0, 'HQ overloaded'], directOver: [n, n, null], placeable: [30, 30, null], none: null, stale: [n, n, null] };
    ctx.recorder.event('fleet-demand-one-count', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a busy HQ hid the fleet work, or the board was counted twice', diff: JSON.stringify({ got, want }) };
  },
}];
