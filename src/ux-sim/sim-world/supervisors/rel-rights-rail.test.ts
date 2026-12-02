import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './rel-rights-rail.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: REL-RIGHTS-RAIL', () => {
  test('pack and expect shard register supervisors/REL-RIGHTS-RAIL as green', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['REL-RIGHTS-RAIL']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'REL-RIGHTS-RAIL')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/REL-RIGHTS-RAIL']?.expect).toBe('green');
  });

  test('REL-RIGHTS-RAIL passes on both engines across 5 seeds', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-rel-rights-rail-'));
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'REL-RIGHTS-RAIL',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `rel-rights-rail-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({ scenario: 'REL-RIGHTS-RAIL', actual: 'pass', verdict: 'pass' });
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
