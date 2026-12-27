import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

for (const scene of ['GOAL-REBUILD-GOAL-CARRY-CORE-MUSTFIX-PROOF', 'FINDING-REPAIR-REBUILD-GOAL-CARRY-CORE-MUSTFIX']) {
  test(`${scene} seeds 1..3`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'rebuild-proof-'));
    try {
      const result = await runSimKit({ ref: `supervisors/${scene}`, seeds: [1, 2, 3], engine: 'both', isolate: 'inline',
        isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
      expect(result.receipt.why).toEqual([]);
      expect(result.receipt.verdict).toBe('green');
      expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
    } finally { rmSync(parent, { recursive: true, force: true }); }
  }, 300_000);
}
