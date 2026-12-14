import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const scenario of [
  'REVIEW-RELAY-NO-CROSS-MODEL-SPILL',
  'REVIEW-RELAY-NO-CROSS-MODEL-SPILL-EDGES',
  'REVIEW-RELAY-NO-CROSS-MODEL-SPILL-EVENT',
]) {
  for (const seed of [1, 2, 3]) {
    test(`${scenario} passes on seed ${seed}`, async () => {
      const stateRoot = mkdtempSync(join(tmpdir(), 'review-relay-sim-'));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors', only: scenario, engine: 'both', seed,
          stateRoot, runId: 'review-relay', expectBaseFile: null, isolate: 'inline',
        });
        expect(result.scenarios.map(row => [row.scenario, row.actual, row.verdict])).toEqual([
          [scenario, 'pass', 'pass'],
          [scenario, 'pass', 'pass'],
        ]);
        expect(result.ok).toBe(true);
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    }, 30_000);
  }
}
