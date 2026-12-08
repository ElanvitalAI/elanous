import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`code-edit/REVIEW-TURNAROUND-FALLBACK passes on seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'review-turnaround-fallback-'));
    try {
      const result = await runSimWorlds({
        worldId: 'code-edit',
        seed,
        engine: 'both',
        only: 'REVIEW-TURNAROUND-FALLBACK',
        stateRoot,
        runId: `review-turnaround-fallback-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'REVIEW-TURNAROUND-FALLBACK', 'pass', null],
          ['graph', 'REVIEW-TURNAROUND-FALLBACK', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
