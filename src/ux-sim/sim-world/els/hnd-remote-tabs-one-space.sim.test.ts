// ELS-HND-REMOTE-TABS-ONE-SPACE-1 under bun test (seeds 1–3 × legacy/graph · a seeded random per run).
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hnd-remote-tabs-one-space.js';

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('the scene list is literal', () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['HND-REMOTE-TABS-ONE-SPACE']);
});

test('HND-REMOTE-TABS-ONE-SPACE · seeds 1–3 × legacy/graph green', async () => {
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3]) {
    const ctx = { world: 'els', scenarioId: 'HND-REMOTE-TABS-ONE-SPACE', seed, engine, universeRoot: '/nonexistent',
      recorder: { event: () => undefined }, random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    out.push(`${engine}/${seed} ${result.ok ? 'green' : `red ${(result as { reason?: string }).reason}`}`);
  }
  expect(out).toEqual(['legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'graph/1 green', 'graph/2 green', 'graph/3 green']);
});
