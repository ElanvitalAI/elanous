// TM-TICK-UNDER-20 (OP 12-10): the shipped map budget keeps one train-manager tick's worst-case git work (every symbol diff and every
// merge-tree pair at git_timeout_ms) inside 20 min — the tick's sub-thread cap is 30 min (graphs/triggers/recipes.yaml) and the
// rest of the tick needs its share. 12-10 03:43→04:4xZ: budgets 30 ⊕ 40 at ~30 s each ran every tick past the cap (last-tick 03:37Z).
import { expect, test } from 'bun:test';
import { loadOverlapPolicy } from './index.js';

test('TM-TICK-UNDER-20 · shipped budgets: worst-case map git ≤ 20 min per tick', () => {
  const p = loadOverlapPolicy();
  const worstMin = ((p.symbolHeadsMax + p.mergeTreePairsMax + p.fetchHeadsMax) * p.gitTimeoutMs) / 60_000;
  expect(worstMin).toBeLessThanOrEqual(20); // 출처: #45042 — 12-10 measured tick rc124 at the 30-min sub-thread cap (recipes.yaml) — 20 min leaves the rest of the tick 10
  expect(p.symbolHeadsMax).toBeGreaterThan(0); expect(p.mergeTreePairsMax).toBeGreaterThan(0); // 출처: #45042 — a zero budget turns the map's symbol / conflict edges off — not a cap
});
