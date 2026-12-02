import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './dup-pr-same-cell-supersede.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: DUP-PR-SAME-CELL-SUPERSEDE', () => {
  test('pack and expect shard register supervisors/DUP-PR-SAME-CELL-SUPERSEDE as green', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['DUP-PR-SAME-CELL-SUPERSEDE']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'DUP-PR-SAME-CELL-SUPERSEDE')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/DUP-PR-SAME-CELL-SUPERSEDE']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-dup-pr-supersede-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'DUP-PR-SAME-CELL-SUPERSEDE',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `dup-pr-supersede-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({ scenario: 'DUP-PR-SAME-CELL-SUPERSEDE', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
