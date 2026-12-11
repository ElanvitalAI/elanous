import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`DSP supply refill widens to the next priority tier (seed ${seed})`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'dsp-tier-widen-'));
    try {
      const result = await runSimWorlds({
        worldId: 'dsp',
        seed,
        engine: 'both',
        only: 'SUPPLY-CANDIDATE-TIER-WIDEN',
        stateRoot,
        runId: `dsp-tier-widen-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'SUPPLY-CANDIDATE-TIER-WIDEN', 'pass', null],
          ['graph', 'SUPPLY-CANDIDATE-TIER-WIDEN', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
