import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('split graph delivery and recovery through the fleet driver', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-64553-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-64553-PROOF', seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-64553-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: #64553
}, 120_000);
