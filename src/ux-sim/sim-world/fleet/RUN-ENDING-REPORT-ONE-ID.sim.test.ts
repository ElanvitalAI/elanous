import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './run-ending-report-one-id.js';

for (const seed of [1, 2]) {
  test(`fleet/RUN-ENDING-REPORT-ONE-ID seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'run-ending-scene-'));
    try {
      const ctx = { world: 'fleet', scenarioId: 'RUN-ENDING-REPORT-ONE-ID', seed, engine: 'fleet', universeRoot,
        recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 120_000);
}
