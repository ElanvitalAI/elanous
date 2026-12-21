// GUARDIAN-SPOT-DEMAND-FLEET-QUEUE (0.4.22 · P0) — the guardian's spot-demand forecast counts the fleet repair backlog
// (conductor repair rows ⊕ red pregates with no repair row — a drive queue of 80+), not only the pregate queue.
// Done when: the repair fix is landed (#48345) ⊕ this scene is GREEN and RED with the fix off ⊕ one live run id is on the cell · no shadow mode.
// Drives the REAL nodeFacts (src/res-graphs/spot-workers.ts → forecastStages · reconcileRepair → repairDepth) over a fake conductor
// ledger on disk and a fake relay. Expected values are literals written here, never read back from the product.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeFacts, type SpotDeps, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { spotWorld } from './guardian-spot-workers.js';

// Fixture literals: 82 conductor repair rows + 3 red pregates that have no repair row yet = a drive queue of 85 (≥ 80).
const REPAIR_ROWS = 82;
const RED_PREGATES = [9001, 9002, 9003];
const WANT_REPAIRS = 85;
// The pregate lane is idle (queue 0, no wait): the old forecast read only this and answered «no demand».
const IDLE_PREGATE: StageSlots = { stages: { land: { localRoom: 1, cap: 1, queueDepth: 0, kpi: { waitPerSlot: 0 } } } }; // source: R-TST16 · idle pregate lane fixture

/** RED reason the scene observes when the repair demand is switched off (policy `demand.stages` impl off). */
const REPAIR_OFF_RED = 'repair backlog of 85 is invisible to the spot forecast — the plan is empty while the pregate queue is idle';

async function measure(universe: string, repairDemand: boolean): Promise<{ ok: true } | { ok: false; diff: string }> {
  const dir = join(universe, 'seat', 'conductor');
  mkdirSync(dir, { recursive: true });
  const w = spotWorld(universe, {
    conductorDir: dir, launchHosts: () => [], relayRoom: async () => ({ slots: 90 }), stageSlots: () => IDLE_PREGATE,
    lease: async () => ({ ok: true, detail: 'leased' }), readBatch: () => null,
  });
  try {
    w.setPressure(false);
    const policy = loadFleetConductorPolicy();
    const kind = policy.board.kinds.find(k => k.repairsPr)!;
    const at = w.now.toISOString();
    const ledger = readLedger({ dir });
    for (let i = 1; i <= REPAIR_ROWS; i++) {
      const id = kind.prefix + i;
      const g: GoalRow = {
        id, kind: kind.kind, status: 'verified', at, priority: 'P0', world: 'supervisors', version: '0.4.22',
        title: id, done: id, why: id, goal: id, route: 'goal', attempts: 0, triedHosts: [], // source: R-TST16 · a freshly routed goal has zero attempts
      };
      ledger.goals[id] = g;
    }
    for (const pr of RED_PREGATES) ledger.pregates[pr] = { state: 'red', pr, version: null, world: null, cell: null, at, tried: [], requeues: 0 };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));

    const on = w.deps();
    const d: SpotDeps = repairDemand ? on : {
      ...on, policy: { ...on.policy, demand: { ...on.policy.demand, stages: on.policy.demand.stages.map(s => s.stage === 'impl' ? { ...s, on: false } : s) } },
    };
    await nodeFacts(d);
    const demand = JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8')).demand as { plan?: Array<Record<string, unknown>>; why?: string };
    const diffs: string[] = [];
    const row = demand.plan?.[0];
    if (demand.plan?.length !== 1 || row?.stage !== 'impl' || row.forecast !== WANT_REPAIRS || row.servable !== WANT_REPAIRS || row.workers !== 1) {
      diffs.push(`plan: got ${JSON.stringify(demand.plan ?? [])} want one impl row forecast ${WANT_REPAIRS} servable ${WANT_REPAIRS} workers 1`);
    }
    if (demand.why !== `impl ${WANT_REPAIRS}/${WANT_REPAIRS}`) diffs.push(`why: got ${JSON.stringify(demand.why)} want "impl ${WANT_REPAIRS}/${WANT_REPAIRS}"`);
    return diffs.length ? { ok: false, diff: diffs.join(' | ') } : { ok: true };
  } finally { w.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-SPOT-DEMAND-FLEET-QUEUE',
    title: 'Guardian spot demand counts the fleet repair backlog (80+ repair rows), not only the pregate queue',
    async run(ctx) {
      const r = await measure(ctx.universeRoot, true);
      ctx.recorder.event('spot-demand', { repairDemand: true, ok: r.ok });
      return r.ok ? { ok: true } : simWorldFailure(r.diff);
    },
  },
  {
    id: 'GUARDIAN-SPOT-DEMAND-FLEET-QUEUE-REPAIR-OFF',
    title: 'With the repair demand switched off the same 85-row backlog is invisible to the spot forecast (control — expected red)',
    async run(ctx) {
      const r = await measure(ctx.universeRoot, false);
      ctx.recorder.event('spot-demand', { repairDemand: false, ok: r.ok });
      return r.ok ? { ok: true } : simWorldFailure(r.diff, REPAIR_OFF_RED);
    },
  },
];
