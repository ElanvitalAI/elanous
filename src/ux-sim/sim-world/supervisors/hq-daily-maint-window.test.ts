import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './hq-daily-maint-window.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: HQ-DAILY-MAINT-WINDOW', () => {
  test('pack and expect shard register supervisors/HQ-DAILY-MAINT-WINDOW as green', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['HQ-DAILY-MAINT-WINDOW']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'HQ-DAILY-MAINT-WINDOW')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/HQ-DAILY-MAINT-WINDOW']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-hq-maint-window-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'HQ-DAILY-MAINT-WINDOW',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `hq-maint-window-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({ scenario: 'HQ-DAILY-MAINT-WINDOW', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
