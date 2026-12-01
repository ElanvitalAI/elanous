// LAND-DECIDE-INCREMENTAL SIM-WORLD registration + 5-seed both-engine verification.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACKS_DIR = join(REPO, 'src/ux-sim/worlds');
const EXPECT_FILE = join(PACKS_DIR, 'sim-world-expect.json');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('SIM-WORLD supervisors/LAND-DECIDE-INCREMENTAL', () => {
  test('registered green in supervisors expect table and passes seeds 1..5 on both engines', async () => {
    const table = readSimWorldExpectTable(EXPECT_FILE);
    expect(table.entries['supervisors/LAND-DECIDE-INCREMENTAL']?.expect).toBe('green');

    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-land-decide-inc-'));
    tempDirs.push(stateRoot);
    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: 'LAND-DECIDE-INCREMENTAL',
        expectBaseFile: null,
        runId: `land-decide-inc-s${seed}`,
        stateRoot,
        packRoot: PACKS_DIR,
        expectFile: EXPECT_FILE,
        isolate: 'inline',
      });
      expect(summary.ok).toBe(true);
      expect(summary.counts.pass).toBe(2);
      expect(summary.counts.regression).toBe(0);
    }
  }, 60_000); // 출처: 내부 문서 `CONDUCTOR` — 5 seeds × both engines 250-PR incremental decide sim
});
