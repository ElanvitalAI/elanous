import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { createSimWorldRecorder } from '../recorder.js';
export function sceneTests(scenarios: readonly SimWorldScenario[], seeds: readonly number[] = [1, 2, 3, 4, 5]): void {
  for (const scene of scenarios) for (const seed of seeds) test(`${scene.id} seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'green-command-'));
    try {
      const ctx = { world: 'fleet', scenarioId: scene.id, seed, engine: 'graph', universeRoot, recorder: createSimWorldRecorder({ dir: universeRoot, world: 'fleet', scenario: scene.id, engine: 'graph', seed }), random: () => 0.5, device: () => { throw Error('no device'); }, readProduct: () => { throw Error('no product read'); } } as SimWorldScenarioContext;
      expect(await scene.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 900_000);
}
