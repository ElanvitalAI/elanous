// SPOT-FORECAST-RESERVATION-ACCOUNTING-FU — Relay slots are debited in policy order so review keeps its room
// The real guardian-spot-workers graph (forecastStages via nodeFacts) runs against a fake cloud in ctx.universeRoot.
// Expected numbers are literals: spot width 3 slots/worker (graphs/policies/guardian-spot-workers.yaml demand.slots_per_worker),
// stage order impl → review (same file), relay room and snapshots chosen by this scene.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capacityAskOf } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import type { StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface Row { stage: string; forecast: number; servable: number; workers: number; reason?: string }
interface Case { name: string; relay: number; impl: number; review: number; reviewRoom: number; repairs?: boolean }

/** Run one guardian pass and return the per-stage forecast rows it reported. */
async function forecast(root: string, c: Case): Promise<Record<string, Row>> {
  let warm = true;
  const w = spotWorld(join(root, c.name), {
    conductorDir: join(root, c.name), launchHosts: () => [], placedBatches: () => ({}), deskRunning: () => ({}),
    relayRoom: async () => ({ slots: c.relay }),
    stageSlots: (): StageSlots => ({ stages: warm ? { pregate: { queueDepth: 1 } }
      : { impl: { queueDepth: c.impl, localRoom: 0 }, review: { queueDepth: c.review, room: c.reviewRoom } } }),
  });
  try {
    w.setPressure(false);
    await w.walk('guardian-spot-workers');
    warm = false;
    w.tick(w.deps().policy.launchWhen.maxFactAgeMin);
    // The conductor's fresh placeable count is the source of impl demand when conductorDir is set.
    if (c.impl > 0) writeFileSync(join(root, c.name, 'place-stuck.json'), JSON.stringify({ at: w.now.toISOString(), placeable: c.impl, placeableRepairs: 0 }));
    if (c.repairs) {
      const policy = loadFleetConductorPolicy();
      const kind = policy.board.kinds.find(k => k.repairsPr)!;
      const at = w.now.toISOString();
      const ledger = readLedger({ dir: join(root, c.name) });
      for (let i = 1; i <= 20; i++) {
        const id = kind.prefix + i;
        ledger.goals[id] = { id, kind: kind.kind, status: 'verified', at, priority: 'P0', world: 'supervisors',
          version: '0.4.23', title: id, done: id, why: id, goal: id, route: 'goal', attempts: 0, triedHosts: [] };
      }
      writeFileSync(join(root, c.name, 'ledger.json'), JSON.stringify(ledger));
      const ask = capacityAskOf({ deficit: 1, freeHosts: 0, waiting: 20, hostSlots: [] }, policy, w.now);
      mkdirSync(join(w.root, 'kpi-capacity'), { recursive: true });
      writeFileSync(spotAskPath(w.root), JSON.stringify({ at, ...ask, stage: 'impl', by: 'DSP' }));
    }
    await w.walk('guardian-spot-workers');
    const rows: Record<string, Row> = {};
    for (const e of w.events()) if (e.kind === 'spot-forecast') rows[String(e.stage)] = e as unknown as Row;
    return rows;
  } finally { w.restoreEnv(); }
}

const pick = (r: Row | undefined) => r ? { forecast: r.forecast, servable: r.servable, workers: r.workers, reason: r.reason } : undefined;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-FORECAST-RESERVATION-ACCOUNTING-FU',
    title: "Relay slots are debited in policy order so review keeps its room",
    async run(ctx) {
      const root = join(ctx.universeRoot, 'spot-forecast-accounting-s' + ctx.seed);
      const diffs: string[] = [];
      const expectRow = (label: string, got: Row | undefined, want: { forecast: number; servable: number; workers: number; reason?: string }) => {
        const a = JSON.stringify(pick(got)); const b = JSON.stringify(want);
        ctx.recorder.event('spot-forecast-row', { label, got: pick(got) });
        if (a !== b) diffs.push(`${label}: got ${a} want ${b}`);
      };
      // 1. Whole-worker impl demand: 6 slots → 2 workers debit 6 of 20 relay slots; review gets the remaining 14.
      const plain = await forecast(root, { name: 'plain', relay: 20, impl: 6, review: 20, reviewRoom: 20 });
      expectRow('plain impl', plain.impl, { forecast: 6, servable: 6, workers: 2 });
      expectRow('plain review', plain.review, { forecast: 20, servable: 14, workers: 5, reason: 'Relay capacity' });
      // 2. Repair-only demand keeps ONE proof worker (3 slots): only those 3 slots leave the relay, review keeps 17.
      const repair = await forecast(root, { name: 'repair', relay: 20, impl: 0, review: 20, reviewRoom: 20, repairs: true });
      expectRow('repair impl', repair.impl, { forecast: 20, servable: 20, workers: 1 });
      expectRow('repair review', repair.review, { forecast: 20, servable: 17, workers: 6, reason: 'Relay capacity' });
      // 3. Review has zero reviewer room: nothing is served to review and impl's debit is untouched.
      const full = await forecast(root, { name: 'full', relay: 20, impl: 6, review: 20, reviewRoom: 0 });
      expectRow('full impl', full.impl, { forecast: 6, servable: 6, workers: 2 });
      expectRow('full review', full.review, { forecast: 20, servable: 0, workers: 0, reason: 'Reviewer capacity' });
      // 4. A stage-tagged impl capacity ask overlaps gate-only repairs, even with no reviewer room.
      const fullRepair = await forecast(root, { name: 'full-repair', relay: 20, impl: 0, review: 20, reviewRoom: 0, repairs: true });
      expectRow('zero-room capacity.stage impl repair limit', fullRepair.impl, { forecast: 20, servable: 20, workers: 1 });
      expectRow('zero-room repair review', fullRepair.review, { forecast: 20, servable: 0, workers: 0, reason: 'Reviewer capacity' });
      return diffs.length ? simWorldFailure(diffs.join('\n'), diffs[0]) : { ok: true };
    },
  },
];
