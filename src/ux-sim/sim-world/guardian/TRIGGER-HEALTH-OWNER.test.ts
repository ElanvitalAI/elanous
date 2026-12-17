import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`guardian/TRIGGER-HEALTH-OWNER isolated scene seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'trigger-health-scene-'));
    try {
      const result = await runSimWorlds({ worldId: 'guardian', seed, engine: 'both', only: 'TRIGGER-HEALTH-OWNER',
        stateRoot, runId: `trigger-health-owner-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([['legacy', 'TRIGGER-HEALTH-OWNER', 'pass', null], ['graph', 'TRIGGER-HEALTH-OWNER', 'pass', null]]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 60_000);
}
