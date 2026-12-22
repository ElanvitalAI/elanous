import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

for (const scene of ['GOAL-OFFICE-ROLLOUT-PROGRESS-VIEW-PROOF', 'OFFICE-ROLLOUT-LEDGER-GAP', 'OFFICE-ROLLOUT-LARGE-FINAL']) {
  test(`desktop/${scene}`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'office-rollout-'));
    try {
      const result = await runSimKit({ ref: `desktop/${scene}`, seeds: [1], isolate: 'inline',
        isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
      expect(result.receipt.verdict).toBe('green');
      expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    } finally { rmSync(parent, { recursive: true, force: true }); }
  }, 120000);
}
