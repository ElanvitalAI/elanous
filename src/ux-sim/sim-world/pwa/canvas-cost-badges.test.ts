import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5, 6]) { // Source: CANVAS-COST-BADGES three synthetic runs × two rounds.
  test(`seed ${seed}: three cost lines give matching badge totals`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'canvas-cost-badges-'));
    try {
      const result = await runSimWorlds({ worldId: 'pwa', only: 'CANVAS-COST-BADGES', engine: 'legacy', seed, stateRoot, runId: `canvas-cost-badges-${seed}`, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toHaveLength(1);
      expect(result.scenarios[0]).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 120_000); // Source: test/rules-contract.test.ts live gate bound.
}
