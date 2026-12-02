// LAND-CAPACITY-AUTOSCALE scenes under bun test (seeds 1–5 × legacy/graph labels · a seeded random per run) — the pack rows in
// sim-world-supervisors.yaml run the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { backlogRun, raceRun, simWorldScenarios } from './land-capacity.js';

/** mulberry32 — the same seed and engine give the same sequence (never Math.random in a scene). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const ctxOf = (id: string, seed: number, engine: 'legacy' | 'graph') => ({ world: 'supervisors', scenarioId: id, seed, engine, universeRoot: '/nonexistent', recorder: { event: () => {} },
  random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext);
const IDS = ['LAND-CAP-R1', 'LAND-CAP-R2', 'LAND-CAP-T1'];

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
  }, 600_000);
}

test('table (printed for the PR body) — R1 old vs retry · T1 backlog 120', async () => {
  const rows: string[] = [];
  for (const seed of [1, 2, 3, 4, 5]) {
    const c = ctxOf('LAND-CAP-R1', seed, 'legacy');
    const o = await raceRun(c, false); const n = await raceRun(c, true);
    rows.push(`R1 seed ${seed}: old landed ${o.landed}/32 · launches ${o.launches} · stuck merge-conflict ${o.stuck} | retry landed ${n.landed}/32 · launches ${n.launches} · races ${n.races}`);
    const t = await backlogRun(ctxOf('LAND-CAP-T1', seed, 'legacy'));
    rows.push(`T1 seed ${seed}: first hour ${t.firstHour} lands · all ${t.landed}/120 by minute ${t.lastLandMin} · launches ${t.launches} · races ${t.races} · peak ${t.peak} · first signal waiting ${String(t.firstSignal?.waiting)} ready ${String(t.firstSignal?.ready)}`);
    expect(n.landed).toBe(32);
  }
  console.log(rows.join('\n'));
}, 600_000);
