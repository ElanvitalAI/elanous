// LAND-BATCH-TRAIN sim scenes under bun test — seeds 1–5 × legacy/graph engine labels; the pack rows in
// sim-world-smart-merge.yaml run the same module through `eln sim world run smart-merge`.
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { landBatchTrainScenarios } from './land-batch-train-scenes.js';

test('the scene list is literal', () => {
  expect(landBatchTrainScenarios.map(s => s.id)).toEqual(['LBT-FOUR-READY', 'LBT-BISECT', 'LBT-EXCLUDE']);
});

for (const scene of landBatchTrainScenarios) {
  test(`${scene.id} · seeds 1–5 × legacy/graph green`, async () => {
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const ctx = { world: 'smart-merge', scenarioId: scene.id, seed, engine, universeRoot: '/nonexistent-lbt-universe',
        recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap(e => [1, 2, 3, 4, 5].map(s => `${e}:${s}:ok`)));
  });
}
