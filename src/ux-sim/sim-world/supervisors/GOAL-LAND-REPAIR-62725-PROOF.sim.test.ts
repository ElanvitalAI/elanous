import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('supervisors/GOAL-LAND-REPAIR-62725-PROOF on two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'repair-62725-proof-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-62725-PROOF', seeds: [1, 2], isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
