import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './cos-card-cap-starve.js';

// 5 seeds × ~4 real supervisor ticks × both engines per test — over bun's 5 s default (sibling sim tests carry the same bound)
setDefaultTimeout(240_000);

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: COS-CARD-CAP-STARVE', () => {
  test('pack and expect shard register supervisors/COS-CARD-CAP-STARVE as green', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['COS-CARD-CAP-STARVE']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'COS-CARD-CAP-STARVE')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/COS-CARD-CAP-STARVE']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`COS-CARD-CAP-STARVE passes on both engines (seed ${seed})`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-cos-cap-starve-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'COS-CARD-CAP-STARVE',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `cos-cap-starve-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({ scenario: 'COS-CARD-CAP-STARVE', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
