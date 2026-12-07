import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`GUARDIAN's stopped pulse opens a RUN-DOCTOR incident (seed ${seed})`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'guardian-stall-'));
    try {
      const result = await runSimWorlds({
        worldId: 'guardian', seed, engine: 'graph', only: 'LOOP-V4-WAVE2-GUARDIAN-STALL',
        stateRoot, runId: 'guardian-stall', expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.verdict, row.observedReason]))
        .toEqual([['LOOP-V4-WAVE2-GUARDIAN-STALL', 'pass', null]]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000); // Match the per-scenario budget in guardian/scenarios.test.ts.
}
