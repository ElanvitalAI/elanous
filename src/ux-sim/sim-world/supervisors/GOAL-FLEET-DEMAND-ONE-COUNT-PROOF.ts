// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) N/A.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotPolicy, nodeFacts, relayRoomOf, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

/** 12-22 13:37: HQ load per core, the hand queue the guardian counted, the fleet's own waiting goals. */
export const TODAY = { load: 2.74, hands: 2666, waiting: 834, relayFree: 5 };
type Case = { load?: number; directSlots?: number; placeable?: number; placeableRepairs?: number; countAgeMin?: number };

/** The product demand forecast of the implementation lane for one HQ state. */
export async function fleetDemand(root: string, c: Case = {}) {
  const dir = join(root, 'conductor');
  mkdirSync(dir, { recursive: true });
  const loadMax = loadSpotPolicy().demand.relayHqLoadPerCpuMax;
  const world = spotWorld(join(root, 'spots'), {
    conductorDir: dir, launchHosts: () => [],
    relayRoom: async () => relayRoomOf({ loadPerCpu: c.load ?? TODAY.load, loadMax, directSlots: c.directSlots ?? 0, relay: { slots: TODAY.relayFree } }),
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
  title: 'A busy HQ sends fleet work out: demand is the fleet count, and granted relay sessions bound the machines even above the HQ load line',
  async run(ctx) {
    const over = loadSpotPolicy().demand.relayHqLoadPerCpuMax, age = loadSpotPolicy().launchWhen.placeCountMaxAgeMin;
    const run = (name: string, c: Case) => fleetDemand(join(ctx.universeRoot, name), c);
    const got = { today: await run('today', {}), direct: await run('direct', { directSlots: 10 }), relayOver: await run('over', { load: over }), directOver: await run('direct-over', { load: over, directSlots: 10 }),
      placeable: await run('placeable', { directSlots: 30, placeable: 30, placeableRepairs: 4 }), none: await run('none', { directSlots: 30, placeable: 0 }), stale: await run('stale', { directSlots: TODAY.waiting, placeable: 0, countAgeMin: age + 1 }),
      // 12-23: the conductor's next count comes 51 min after the last one, and the machines for its goals wait for it.
      betweenRounds: await run('between', { directSlots: 30, placeable: 30, placeableRepairs: 4, countAgeMin: 51 }) };
    const n = TODAY.waiting;
    const want = { today: [n, TODAY.relayFree, 'Relay capacity'], direct: [n, 10 + TODAY.relayFree, 'Relay capacity'], relayOver: [n, TODAY.relayFree, 'Relay capacity'], directOver: [n, 10 + TODAY.relayFree, 'Relay capacity'], placeable: [30, 30, null], none: null, stale: [n, n, null], betweenRounds: [30, 30, null] };
    ctx.recorder.event('fleet-demand-one-count', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a busy HQ hid the fleet work, or the board was counted twice', diff: JSON.stringify({ got, want }) };
  },
}];
