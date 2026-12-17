import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`supervisors/GOAL-LAND-REPAIR-45613-PROOF isolated scene seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'trigger-health-scene-'));
    try {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: 'GOAL-LAND-REPAIR-45613-PROOF',
        stateRoot, runId: `trigger-health-owner-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([['legacy', 'GOAL-LAND-REPAIR-45613-PROOF', 'pass', null], ['graph', 'GOAL-LAND-REPAIR-45613-PROOF', 'pass', null]]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 60_000);
}
