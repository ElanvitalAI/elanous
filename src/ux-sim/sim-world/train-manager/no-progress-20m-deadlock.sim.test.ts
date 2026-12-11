import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`train-manager/NO-PROGRESS-20M-DEADLOCK passes on seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'train-no-progress-deadlock-'));
    try {
      const result = await runSimWorlds({
        worldId: 'train-manager',
        seed,
        engine: 'both',
        only: 'NO-PROGRESS-20M-DEADLOCK',
        stateRoot,
        runId: `train-no-progress-deadlock-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'NO-PROGRESS-20M-DEADLOCK', 'pass', null],
          ['graph', 'NO-PROGRESS-20M-DEADLOCK', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
