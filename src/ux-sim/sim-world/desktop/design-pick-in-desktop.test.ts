import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './design-pick-in-desktop.js';

for (const scenario of simWorldScenarios) {
  for (const seed of [1, 2, 3]) {
    test(`${scenario.id} seed ${seed} picks, overlays and applies through the source map`, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), 'design-pick-sim-'));
      const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: scenario.id, engine: 'legacy', seed });
      const ctx: SimWorldScenarioContext = { universeRoot, world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, random: () => 0.5, device() { throw new Error('No devices'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder };
      try { expect(await scenario.run(ctx)).toEqual({ ok: true }); }
      finally { rmSync(universeRoot, { recursive: true, force: true }); }
    });
  }
}
