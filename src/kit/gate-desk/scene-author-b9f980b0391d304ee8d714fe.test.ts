import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimKitPolicy } from '../../ux-sim/simkit/policy.js';
import { runSimKit } from '../../ux-sim/simkit/run.js';

const policy = loadSimKitPolicy();
const id = 'PREGATE-FOCUSED-BASELINE-SUBTRACT-SPACES';
for (const engine of ['legacy', 'graph'] as const) {
  test(`${engine} publishes only main's focused failures as preexisting`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'focused-baseline-'));
    try {
      const { receipt } = await runSimKit({
        ref: `supervisors/${id}`, engine, parent, isolate: 'inline',
        isolationDeps: { lockParent: parent, portFree: async () => true },
        publish: () => null, sourceHead: null,
      });
      expect(receipt.verdict, receipt.runs.find(row => !row.ok)?.firstDiff ?? receipt.why.join(', ')).toBe('green');
      expect(receipt.scenes).toEqual([id]);
      expect(receipt.totals.pass).toBe(policy.run.defaultSeeds);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, policy.run.wallBudgetMs);
}
