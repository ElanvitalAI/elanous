import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const [worldId, only] of [
  ['ops', 'CHILD-HARNESS-ELN-MODEL-ARGV-2'],
  ['supervisors', 'GOAL-CHILD-HARNESS-ELN-MODEL-ARGV-4-PROOF'],
] as const) {
  test(`${worldId}/${only} passes on both engines`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'model-argv-gate-'));
    try {
      const result = await runSimWorlds({
        worldId, only, runId: only, seed: 1, engine: 'both', stateRoot, isolate: 'inline', expectBaseFile: null,
      });
      expect(result.scenarios.map(row => [row.scenario, row.engine, row.actual, row.verdict]), JSON.stringify(result.scenarios)).toEqual([
        [only, 'legacy', 'pass', 'pass'],
        [only, 'graph', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000);
}
