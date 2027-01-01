import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('L2b repair and current isolation ladder run together', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-59766-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-59766-PROOF', seeds: [1],
      engine: 'both', isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-59766-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 300_000); // source: src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-50119-PROOF.test.ts
