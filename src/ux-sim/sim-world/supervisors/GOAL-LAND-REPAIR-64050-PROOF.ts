import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64050-PROOF',
  title: 'Spot harvest proof survives parallel simulations',
  async run() {
    const parent = mkdtempSync(join(tmpdir(), 'spot-proof-'));
    try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/SPOT-PULL-FLEET-CAPSULE',
      seeds: [1, 2, 3],
      engine: 'legacy',
      parent,
      parallel: 3,
      publish: () => null,
      sourceHead: null,
    });
    if (receipt.verdict === 'green' && receipt.runs.length === 3 && receipt.runs.every(run => run.status === 'pass' && run.verdicts.legacy === 'pass')) return { ok: true };
    return { ok: false, diff: JSON.stringify(receipt.runs.map(({ status, firstDiff }) => ({ status, firstDiff }))) };
    } finally { rmSync(parent, { recursive: true, force: true }); }
  },
}];
