import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('verification returns the missing fact after two ineffective repairs on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'verify-rework-budget-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/SUPERVISORS-VERB-VERIFY-REWORK-BUDGET', seeds: [1], engine: 'both',
      isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.runs.map(({ verdicts, firstDiff }) => ({ verdicts, firstDiff }))).toEqual([
      { verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
    ]);
    expect(result.receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// 출처: SimKit scene execution timeout, consistent with goal-land-repair-47984-proof.test.ts.
}, 300_000);
