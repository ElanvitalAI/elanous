// HAND-POOL-LEDGER-SCALE sim scene under bun test (seeds 1–5 × legacy/graph labels · a seeded random per run) — the pack row in
// sim-world-supervisors.yaml runs the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hand-pool-scale.js';

/** mulberry32 — the same seed and engine give the same sequence (never Math.random in a scene). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['HAND-POOL-SCALE', 'HAND-POOL-DOOR-REUSE']);
});

test('HAND-POOL-SCALE · seeds 1–5 × legacy/graph green', async () => {
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
    const ctx = { world: 'supervisors', scenarioId: 'HAND-POOL-SCALE', seed, engine, universeRoot: '/nonexistent', recorder: { event: () => {} },
      random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    out.push(`${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff: string }).diff}`}`);
  }
  expect(out).toEqual(['legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'legacy/4 green', 'legacy/5 green', 'graph/1 green', 'graph/2 green', 'graph/3 green', 'graph/4 green', 'graph/5 green']);
});

test('HAND-POOL-DOOR-REUSE · seeds 1–5 × legacy/graph green', async () => {
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
    const ctx = { world: 'supervisors', scenarioId: 'HAND-POOL-DOOR-REUSE', seed, engine, universeRoot: '/nonexistent', recorder: { event: () => {} },
      random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[1]!.run(ctx);
    out.push(`${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff: string }).diff}`}`);
  }
  expect(out).toEqual(['legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'legacy/4 green', 'legacy/5 green', 'graph/1 green', 'graph/2 green', 'graph/3 green', 'graph/4 green', 'graph/5 green']);
});
