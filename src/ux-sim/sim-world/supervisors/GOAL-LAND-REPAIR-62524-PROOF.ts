import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectionCoverage } from '../land/slot-full-short-bench.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62524-PROOF',
  title: 'Record the host that actually acquired the train check slot',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'land-repair-62524-proof-'));
    try {
      const failure = await selectionCoverage(root);
      return failure ? simWorldFailure(failure) : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
