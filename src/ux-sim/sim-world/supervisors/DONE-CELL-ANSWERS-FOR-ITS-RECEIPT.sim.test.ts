import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('done recovery cell accepts only its receipt through the registered scene', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'done-receipt-test-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/DONE-CELL-ANSWERS-FOR-ITS-RECEIPT', seeds: [1, 2, 3, 4, 5], engine: 'both', isolate: 'inline', parent, isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['DONE-CELL-ANSWERS-FOR-ITS-RECEIPT']);
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 300_000);
