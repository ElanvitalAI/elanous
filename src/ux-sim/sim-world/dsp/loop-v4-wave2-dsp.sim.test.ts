import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`DSP v4 budget, bounded threads KPI, claim idempotency, and stopped-tick RUN-DOCTOR incident pass (seed ${seed})`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'dsp-loop-v4-'));
    try {
      const result = await runSimWorlds({
        worldId: 'dsp',
        seed,
        engine: 'both',
        only: 'LOOP-V4-WAVE2-DSP',
        stateRoot,
        runId: `dsp-loop-v4-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'LOOP-V4-WAVE2-DSP', 'pass', null],
          ['graph', 'LOOP-V4-WAVE2-DSP', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
