import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

for (const [worldId, only] of [
  ['ops', 'COREFIX-47553'],
  ['supervisors', 'GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF'],
] as const) {
  test(`${only} survives the merge on both engines`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'land-repair-60589-'));
    try {
      const result = await runSimWorlds({ worldId, seed: 1, engine: 'both', only, stateRoot: root, runId: 'land-repair-60589', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240000);
}
