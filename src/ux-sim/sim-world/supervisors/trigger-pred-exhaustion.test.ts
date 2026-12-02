import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './trigger-pred-exhaustion.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors · TRIGGER-PRED-EXHAUSTION', () => {
  test('scene is registered via per-supervisor shard files', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['TRIGGER-PRED-EXHAUSTION-GH-BUDGET']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'TRIGGER-PRED-EXHAUSTION-GH-BUDGET')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/TRIGGER-PRED-EXHAUSTION-GH-BUDGET']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-pred-exhaustion-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'TRIGGER-PRED-EXHAUSTION-GH-BUDGET',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `sim-pred-exhaustion-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'TRIGGER-PRED-EXHAUSTION-GH-BUDGET', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
