import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './JUDGE-RECEIPT-HEAD-FETCH.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: JUDGE-RECEIPT-HEAD-FETCH', () => {
  test('pack and expect shard register supervisors/JUDGE-RECEIPT-HEAD-FETCH as green', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['JUDGE-RECEIPT-HEAD-FETCH']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'JUDGE-RECEIPT-HEAD-FETCH')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/JUDGE-RECEIPT-HEAD-FETCH']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-judge-receipt-head-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'JUDGE-RECEIPT-HEAD-FETCH',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `judge-receipt-head-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({
            scenario: 'JUDGE-RECEIPT-HEAD-FETCH',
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
