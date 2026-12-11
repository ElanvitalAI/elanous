import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4]) { // Source: CANVAS-AUTOMATIONS-PICKER proof_budget seeds ⊕ contract U1 fixture.
  test(`seed ${seed}: selected automation reaches the trigger registry`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'canvas-automation-'));
    try {
      const result = await runSimWorlds({ worldId: 'pwa', only: 'CANVAS-AUTOMATIONS-PICKER', engine: 'legacy', seed, stateRoot, runId: `canvas-automation-${seed}`, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toHaveLength(1);
      expect(result.scenarios[0]).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 120_000); // Source: test/rules-contract.test.ts live gate bound.
}
