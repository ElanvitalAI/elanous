import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('repair proof exercises the train in both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-64748-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-64748-PROOF', seeds: [1], engine: 'both', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-64748-PROOF']);
    expect(receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
// source: src/ux-sim/sim-world/supervisors/GOAL-LAND-VALUE-LEVERAGE-ORDER-PROOF.sim.test.ts
}, 120_000);
