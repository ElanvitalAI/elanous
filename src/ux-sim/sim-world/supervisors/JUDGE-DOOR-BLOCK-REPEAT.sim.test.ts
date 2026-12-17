import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './JUDGE-DOOR-BLOCK-REPEAT.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: JUDGE-DOOR-BLOCK-REPEAT', () => {
  test('pack and expect shard register supervisors/JUDGE-DOOR-BLOCK-REPEAT as green', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['JUDGE-DOOR-BLOCK-REPEAT']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'JUDGE-DOOR-BLOCK-REPEAT')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/JUDGE-DOOR-BLOCK-REPEAT']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-judge-door-repeat-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'JUDGE-DOOR-BLOCK-REPEAT',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `judge-door-repeat-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({
            scenario: 'JUDGE-DOOR-BLOCK-REPEAT',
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
