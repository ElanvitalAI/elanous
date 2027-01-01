import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) {
  test(`land/OUT-OF-TRAIN-MERGE-SAYS-WHO seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), `oot-says-who-s${seed}-`));
    try {
      const summary = await runSimWorlds({
        worldId: 'land',
        seed,
        engine: 'both',
        only: 'OUT-OF-TRAIN-MERGE-SAYS-WHO',
        expectBaseFile: null,
        runId: `oot-says-who-s${seed}`,
        stateRoot,
        isolate: 'inline',
      });
      expect(summary.ok, JSON.stringify(summary.scenarios)).toBe(true);
      expect(summary.scenarios.map(({ scenario, verdict }) => [scenario, verdict])).toEqual([
        ['OUT-OF-TRAIN-MERGE-SAYS-WHO', 'pass'],
        ['OUT-OF-TRAIN-MERGE-SAYS-WHO', 'pass'],
      ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000);
}
