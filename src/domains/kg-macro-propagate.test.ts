// MKT-ONTO-MACRO-NODES (0.4.13 P1) — tests country/currency/commodity ontology nodes,
// edge meta.half_life_days decay, hypothesis -> confirmed transition, and deterministic
// kg.propagate@1 FOMC -> KRW -> foreign flow -> large-cap {dir, eta, path} repeatability.
import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  ensureKgTables,
  listNodes,
  updateEdgeHypothesisStatus,
} from './kg-store.js';
import {
  KG_PROPAGATE_CONTRACT,
  MACRO_ONTOLOGY_NODE_KINDS,
  propagateKgShock,
  seedFomcKrwMacroChain,
} from './kg-macro-propagate.js';

const VALID_AT = new Date(Date.UTC(2026, 11, 1, 0, 0)).toISOString();
const CONFIRMED_AT = new Date(Date.UTC(2026, 11, 1, 6, 0)).toISOString();

describe('MKT-ONTO-MACRO-NODES — country/currency/commodity ontology & kg.propagate@1', () => {
  test('stores all 3 new macro node kinds (country, currency, commodity) and propagates FOMC -> KRW -> foreign -> large-cap deterministically twice', () => {
    const db = new Database(':memory:');
    try {
      ensureKgTables(db);
      const seeded = seedFomcKrwMacroChain(db, VALID_AT);

      for (const kind of MACRO_ONTOLOGY_NODE_KINDS) {
        expect(listNodes(db, { kind }).length).not.toBe(0);
      }

      const run1 = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1 });
      const run2 = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1 });

      expect(run1.contract).toBe(KG_PROPAGATE_CONTRACT);
      expect(run1).toEqual(run2);
      expect(run1.canonicalHash).toBe(run2.canonicalHash);

      // Default propagation excludes unconfirmed hypothesis edges (GOLD).
      expect(run1.impacts.map((i) => ({ id: i.targetNodeId, dir: i.dir, eta: i.eta, path: i.path }))).toEqual([
        {
          id: seeded.krwNodeId,
          dir: 'up',
          eta: 1,
          path: [seeded.seedNodeId, seeded.krwNodeId],
        },
        {
          id: seeded.foreignFlowNodeId,
          dir: 'down',
          eta: 3,
          path: [seeded.seedNodeId, seeded.krwNodeId, seeded.foreignFlowNodeId],
        },
        {
          id: seeded.largeCapNodeId,
          dir: 'down',
          eta: 4,
          path: [seeded.seedNodeId, seeded.krwNodeId, seeded.foreignFlowNodeId, seeded.largeCapNodeId],
        },
      ]);
    } finally {
      db.close();
    }
  });

  test('hypothesis -> confirmed promotion unlocks edge in default kg.propagate@1 and meta.half_life_days decays magnitude', () => {
    const db = new Database(':memory:');
    try {
      ensureKgTables(db);
      const seeded = seedFomcKrwMacroChain(db, VALID_AT);

      // Before confirmation: GOLD hypothesis is omitted unless includeHypotheses: true.
      const before = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1 });
      expect(before.impacts.some((i) => i.targetNodeId === seeded.goldNodeId)).toBe(false);

      // Promote hypothesis -> confirmed.
      const promoted = updateEdgeHypothesisStatus(db, seeded.hypothesisEdgeId, 'confirmed', CONFIRMED_AT, 'ev:fomc-gold-2022');
      expect(promoted?.meta?.status).toBe('confirmed');
      expect(promoted?.meta?.half_life_days).toBe(21);

      const afterDay0 = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1, elapsedDays: 0 });
      const goldDay0 = afterDay0.impacts.find((i) => i.targetNodeId === seeded.goldNodeId);
      expect(goldDay0).toBeDefined();
      expect(goldDay0?.dir).toBe('down');
      expect(goldDay0?.magnitude).toBe(0.5);

      // After 21 elapsed days (= 1 half-life), magnitude halves exactly from 0.5 -> 0.25.
      const afterHalfLife = propagateKgShock(db, { seedNodeId: seeded.seedNodeId, shockDirection: 1, elapsedDays: 21 });
      const goldHalf = afterHalfLife.impacts.find((i) => i.targetNodeId === seeded.goldNodeId);
      expect(goldHalf?.magnitude).toBe(0.25);
    } finally {
      db.close();
    }
  });
});
