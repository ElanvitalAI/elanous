import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('PR #66180 preserves baseline evidence and harvestable outcomes', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-66180-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-66180-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-66180-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-64053-PROOF.sim.test.ts
}, 120_000);
