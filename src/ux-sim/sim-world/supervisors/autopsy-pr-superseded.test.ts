import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: AUTOPSY-PR-SUPERSEDED', () => {
  test('pack and expect shard register supervisors/AUTOPSY-PR-SUPERSEDED as green', () => {
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'AUTOPSY-PR-SUPERSEDED')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/AUTOPSY-PR-SUPERSEDED']?.expect).toBe('green');
  });

  for (const seed of [1, 2]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-autopsy-superseded-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'AUTOPSY-PR-SUPERSEDED',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `autopsy-superseded-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.scenarios.map(row => row.actual)).toEqual(['pass', 'pass']);
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({ scenario: 'AUTOPSY-PR-SUPERSEDED', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
