import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`DSP refills the conductor queue with pinned goals (seed ${seed})`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'dsp-pin-refill-'));
    try {
      const result = await runSimWorlds({
        worldId: 'dsp',
        seed,
        engine: 'both',
        only: 'DSP-CONDUCTOR-QUEUE-PIN-REFILL',
        stateRoot,
        runId: `dsp-pin-refill-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'DSP-CONDUCTOR-QUEUE-PIN-REFILL', 'pass', null],
          ['graph', 'DSP-CONDUCTOR-QUEUE-PIN-REFILL', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
