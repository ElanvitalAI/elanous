import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`harness/LIVE-REMOTE-BATCH-RECORD passes on seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'live-remote-batch-record-'));
    try {
      const result = await runSimWorlds({
        worldId: 'harness',
        seed,
        engine: 'both',
        only: 'LIVE-REMOTE-BATCH-RECORD',
        stateRoot,
        runId: `live-remote-batch-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'LIVE-REMOTE-BATCH-RECORD', 'pass', null],
          ['graph', 'LIVE-REMOTE-BATCH-RECORD', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
