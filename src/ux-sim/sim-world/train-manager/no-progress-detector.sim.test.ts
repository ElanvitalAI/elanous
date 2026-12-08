import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`train-manager/NO-PROGRESS-DETECTOR passes on seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'train-no-progress-detector-'));
    try {
      const result = await runSimWorlds({
        worldId: 'train-manager',
        seed,
        engine: 'both',
        only: 'NO-PROGRESS-DETECTOR',
        stateRoot,
        runId: `train-no-progress-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'NO-PROGRESS-DETECTOR', 'pass', null],
          ['graph', 'NO-PROGRESS-DETECTOR', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
