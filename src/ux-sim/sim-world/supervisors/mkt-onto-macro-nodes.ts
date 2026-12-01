// SIM-WORLD supervisors · MKT-ONTO-MACRO-NODES (0.4.13 P1):
// Verifies country/currency/commodity nodes, meta.half_life_days decay, hypothesis->confirmed
// promotion, and byte-identical 2-run deterministic kg.propagate@1 output across seeds 1-5.
import { Database } from 'bun:sqlite';
import { ensureKgTables, listNodes, updateEdgeHypothesisStatus } from '../../../domains/kg-store.js';
import {
  KG_PROPAGATE_CONTRACT,
  MACRO_ONTOLOGY_NODE_KINDS,
  propagateKgShock,
  seedFomcKrwMacroChain,
} from '../../../domains/kg-macro-propagate.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMktOntoMacroNodes(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const db = new Database(':memory:');
  try {
    ensureKgTables(db);
    const validAt = new Date(Date.UTC(2026, 11, 1, 0, ctx.seed)).toISOString();
    const seeded = seedFomcKrwMacroChain(db, validAt);

    for (const kind of MACRO_ONTOLOGY_NODE_KINDS) {
      if (listNodes(db, { kind }).length === 0) return fail('missing-macro-node-kind', kind);
    }

    const r1 = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1 });
    const r2 = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1 });
    if (r1.contract !== KG_PROPAGATE_CONTRACT || r1.canonicalHash !== r2.canonicalHash) {
      return fail('non-deterministic-propagation', { h1: r1.canonicalHash, h2: r2.canonicalHash });
    }

    const expectedOrder = [seeded.krwNodeId, seeded.foreignFlowNodeId, seeded.largeCapNodeId];
    if (r1.impacts.map((i) => i.targetNodeId).join(',') !== expectedOrder.join(',')) {
      return fail('fomc-chain-targets-mismatch', r1.impacts);
    }

    // Promote hypothesis edge and verify half-life attenuation.
    updateEdgeHypothesisStatus(db, seeded.hypothesisEdgeId, 'confirmed', validAt, `sim-s${ctx.seed}`);
    const t0 = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1, elapsedDays: 0 });
    const t21 = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1, elapsedDays: 21 });
    const g0 = t0.impacts.find((i) => i.targetNodeId === seeded.goldNodeId);
    const g21 = t21.impacts.find((i) => i.targetNodeId === seeded.goldNodeId);
    if (!g0 || !g21 || g21.magnitude * 2 !== g0.magnitude) {
      return fail('half-life-decay-mismatch', { g0, g21 });
    }

    ctx.recorder.event('sim:mkt-onto-macro-nodes', {
      seed: ctx.seed,
      engine: ctx.engine,
      contract: r1.contract,
      canonicalHash: r1.canonicalHash,
      impactTargets: r1.impacts.map((i) => `${i.targetNodeId}:${i.dir}:${i.eta}d`),
    });
    return { ok: true };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-ONTO-MACRO-NODES',
    title: 'MKT-ONTO-MACRO-NODES verifies country/currency/commodity nodes, half-life decay, and deterministic kg.propagate@1',
    run: runMktOntoMacroNodes,
  },
];
