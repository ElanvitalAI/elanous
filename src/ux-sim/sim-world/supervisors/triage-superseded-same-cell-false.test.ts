import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './triage-superseded-same-cell-false.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: TRIAGE-SUPERSEDED-SAME-CELL-FALSE', () => {
  test('pack and expect shard register supervisors/TRIAGE-SUPERSEDED-SAME-CELL-FALSE as green', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['TRIAGE-SUPERSEDED-SAME-CELL-FALSE']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'TRIAGE-SUPERSEDED-SAME-CELL-FALSE')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/TRIAGE-SUPERSEDED-SAME-CELL-FALSE']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-triage-superseded-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'TRIAGE-SUPERSEDED-SAME-CELL-FALSE',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `triage-superseded-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({ scenario: 'TRIAGE-SUPERSEDED-SAME-CELL-FALSE', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
