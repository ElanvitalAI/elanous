import { createSimWorldRecorder } from '../recorder.js';
import { productReader } from '../product-files.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './rtcu-output-first-card-next.js';

test('RTCU-OUTPUT-FIRST-CARD-NEXT: one result card and process link at the live entry point', async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'RTCU-OUTPUT-FIRST-CARD-NEXT')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'output-next-'));
  try {
    const scenario = simWorldScenarios[0]!;
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: 'fixture', engine: 'legacy', seed: 1 });
    // Source: cell contract proof_budget.seeds = 2.
    for (const seed of [1, 2]) {
      expect(await scenario.run({
        world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
        random: () => 0, device: () => { throw new Error('no device'); },
        recorder, readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
      })).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
