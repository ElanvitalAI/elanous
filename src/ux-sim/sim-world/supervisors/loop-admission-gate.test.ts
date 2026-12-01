// LOOP-AGENT-ADMISSION-GATE sim scene under bun test (seeds 1-5 x legacy/graph both engines) —
// the pack row in sim-world-supervisors.yaml runs the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './loop-admission-gate.js';

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('the admission gate scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['SUP-LOOP-ADMISSION-GATE']);
});

test('SUP-LOOP-ADMISSION-GATE · seeds 1–5 × legacy/graph green with replay equality', async () => {
  const out: string[] = [];
  for (const seed of [1, 2, 3, 4, 5]) {
    const evs: Record<string, unknown[]> = { legacy: [], graph: [] };
    for (const engine of ['legacy', 'graph'] as const) {
      const ctx = {
        world: 'supervisors', scenarioId: 'SUP-LOOP-ADMISSION-GATE', seed, engine, universeRoot: '/nonexistent',
        recorder: { event: (k: string, d: unknown) => { evs[engine]!.push({ k, d }); } },
        random: seeded(seed), device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const r = await simWorldScenarios[0]!.run(ctx);
      out.push(`${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
    expect(evs.graph).toEqual(evs.legacy);
  }
  expect(out).toEqual([
    'legacy/1 green', 'graph/1 green',
    'legacy/2 green', 'graph/2 green',
    'legacy/3 green', 'graph/3 green',
    'legacy/4 green', 'graph/4 green',
    'legacy/5 green', 'graph/5 green',
  ]);
}, 60_000); // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW` — 10회(seed 1~5 × 양 엔진) 실 plugin add + 14개 재판정 시뮬 상한

test('SUP-LOOP-ADMISSION-GATE is registered green in the real world baseline', () => {
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries['supervisors/SUP-LOOP-ADMISSION-GATE']?.expect).toBe('green');
});
