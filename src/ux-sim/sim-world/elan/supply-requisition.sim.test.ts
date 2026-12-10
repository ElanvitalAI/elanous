import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './supply-requisition.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD elan shard: SUPPLY-REQUISITION', () => {
  test('pack and expect shard register elan/SUPPLY-REQUISITION as green', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUPPLY-REQUISITION']);
    const pack = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'SUPPLY-REQUISITION')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['elan/SUPPLY-REQUISITION']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-supply-req-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'elan',
          only: 'SUPPLY-REQUISITION',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `supply-req-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({
            scenario: 'SUPPLY-REQUISITION',
            actual: 'pass',
            verdict: 'pass',
          });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
