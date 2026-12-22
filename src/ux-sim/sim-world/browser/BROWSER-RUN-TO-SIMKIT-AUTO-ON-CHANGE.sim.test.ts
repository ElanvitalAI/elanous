import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './BROWSER-RUN-TO-SIMKIT-AUTO-ON-CHANGE.js';

for (const seed of [1, 2]) for (const repetition of [1, 2, 3]) {
  test(`automatic browser regression gate, seed ${seed}, repetition ${repetition}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'browser-auto-regression-'));
    try {
      for (const scene of simWorldScenarios) {
        const result = await runSimWorldPackInProcess({
          world: 'browser', seed, engine: 'graph', runDir: join(runDir, scene.id), packRoot: SIM_WORLD_PACK_ROOT,
          only: scene.id,
          expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser/BROWSER-RUN-TO-SIMKIT-AUTO-ON-CHANGE.json'),
          expectBaseFile: null,
        });
        expect(result.rows.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual(
          [[scene.id, 'pass', null]]);
      }
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 30_000);
}
