import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`land/FOCUSED-HOST-GONE-REGATE passes on seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'focused-host-gone-regate-'));
    try {
      const result = await runSimWorlds({
        worldId: 'land',
        seed,
        engine: 'both',
        only: 'FOCUSED-HOST-GONE-REGATE',
        stateRoot,
        runId: `focused-host-gone-regate-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'FOCUSED-HOST-GONE-REGATE', 'pass', null],
          ['graph', 'FOCUSED-HOST-GONE-REGATE', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
}
