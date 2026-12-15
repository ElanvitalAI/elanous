import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const scenario of ['LOOP-V4-WAVE2-BUTLER-V4', 'LOOP-V4-WAVE2-BUTLER-KPI'] as const) {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`JUDGE-BUTLER loop v4: budget, thread KPIs, one RUN-DOCTOR incident — ${scenario} (seed ${seed})`, async () => {
      const stateRoot = mkdtempSync(join(tmpdir(), 'butler-v4-'));
      try {
        const result = await runSimWorlds({
          worldId: 'judging', seed, engine: 'graph', only: scenario,
          stateRoot, runId: 'butler-v4', expectBaseFile: null, isolate: 'inline',
        });
        expect(result.scenarios.map(row => [row.scenario, row.verdict, row.observedReason]))
          .toEqual([[scenario, 'pass', null]]);
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    }, 60_000); // Matches the per-scenario budget in guardian/loop-v4-stall.test.ts.
  }
}
