import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsRootsForTesting } from '../../../instance/test-write-guard.js';
import { runSimKit } from '../../simkit/run.js';

test('the repair proof runs under SimKit when its parent is guarded as an operational root', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'repair-53780-simkit-'));
  setOpsRootsForTesting([parent]);
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-53780-PROOF', seeds: [1], engine: 'both',
      isolate: 'inline', parent, isolationDeps: { lockParent: tmpdir(), portFree: async () => true }, publish: () => null, sourceHead: null });
    if (result.receipt.verdict !== 'green') throw new Error(JSON.stringify(result.receipt.runs));
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    setOpsRootsForTesting(null);
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
