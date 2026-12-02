// TRAIN-DESK edge scenes under bun test (seeds 1–5 × legacy/graph labels · a seeded random per run) — the pack rows in
// sim-world-supervisors.yaml run the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { mixedThroughput, simWorldScenarios, throughput } from './train-desk.js';

/** mulberry32 — the same seed and engine give the same sequence (never Math.random in a scene). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const ctxOf = (id: string, seed: number, engine: 'legacy' | 'graph') => ({ world: 'supervisors', scenarioId: id, seed, engine, universeRoot: '/nonexistent', recorder: { event: () => {} },
  random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext);
const IDS = ['TRAIN-DESK-E1', 'TRAIN-DESK-E2', 'TRAIN-DESK-E3', 'TRAIN-DESK-E4', 'TRAIN-DESK-E5', 'TRAIN-DESK-E6', 'TRAIN-DESK-E7', 'TRAIN-DESK-E8', 'TRAIN-DESK-E9', 'TRAIN-DESK-E10', 'TRAIN-DESK-S1', 'TRAIN-DESK-S2', 'TRAIN-DESK-S3', 'TRAIN-DESK-T1'];

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(IDS);
});

for (const [i, id] of IDS.entries()) {
  test(`${id} · seeds 1–5 × legacy/graph green`, async () => {
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const r = await simWorldScenarios[i]!.run(ctxOf(id, seed, engine));
      out.push(`${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff: string }).diff}`}`);
    }
    expect(out).toEqual(['legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'legacy/4 green', 'legacy/5 green', 'graph/1 green', 'graph/2 green', 'graph/3 green', 'graph/4 green', 'graph/5 green']);
  }, 300_000);
}

test('throughput table (3 virtual hours · 60 ready PRs · slots 4 · land 4–20 min) — printed for the PR body', async () => {
  const rows: string[] = [];
  for (const seed of [1, 2, 3, 4, 5]) { const r = await throughput(ctxOf('TRAIN-DESK-T1', seed, 'legacy')); rows.push(`seed ${seed}: old ${r.old} (${(r.old / 3).toFixed(1)}/h · max tick ${r.oldMaxTickMin} min) · v4 ${r.v4} (${(r.v4 / 3).toFixed(1)}/h · max tick ${r.v4MaxTickMin} min)`); expect(r.v4).toBeGreaterThanOrEqual(r.old); }
  console.log(rows.join('\n'));
}, 300_000);

/** #41929 (main 709956222dc0 · «desk submit failed → land in this tick» · an in-tick land holds the tick for its minutes) on the
 *  same S3 stream and this file's seeding — lands in 3 virtual hours. 출처: mixedThroughput run on main 709956222dc0 (12-02). */
const LANDS_41929 = { legacy: [41, 33, 30, 35, 37], graph: [33, 31, 40, 35, 31] } as const;

test('mixed-fault table (S3 · runner deaths ⊕ refused submits) — ≥ #41929 per seed · printed for the PR body', async () => {
  const rows: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
    const r = await mixedThroughput(ctxOf('TRAIN-DESK-S3', seed, engine));
    const base = LANDS_41929[engine][seed - 1]!;
    rows.push(`${engine}/${seed}: old(clean) ${r.old} · #41929 ${base} · no-fallback ${r.v4} · refused submits ${r.refusedSubmits} · incidents ${r.incidents} · in-tick lands ${r.tickLand}`);
    expect(r.v4).toBeGreaterThanOrEqual(base); expect(r.tickLand).toBe(0);
  }
  console.log(rows.join('\n'));
}, 300_000);
