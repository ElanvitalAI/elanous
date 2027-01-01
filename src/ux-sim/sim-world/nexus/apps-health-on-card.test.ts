import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './apps-health-on-card.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) {
  test(`app health scene runs through the Nexus entry with seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'apps-health-scene-'));
    try {
      const scenario = simWorldScenarios[0]!;
      const ctx: SimWorldScenarioContext = {
        world: 'nexus', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
        recorder: createSimWorldRecorder({ dir: universeRoot, world: 'nexus', scenario: scenario.id, engine: 'legacy', seed }),
        random: () => 0,
        readProduct: () => { throw new Error('Unexpected product read'); },
        device: () => { throw new Error('Unexpected device'); },
      };
      const result = await scenario.run(ctx);
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
