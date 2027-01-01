import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-82D0181046CDCC66338A-REST-REMAINING',
  title: 'SimKit design/DESIGN-COMPARE-ON-ALTERNATIVES stays green on 3 seeds',
  async run(ctx) {
    const parent = mkdtempSync(join(ctx.universeRoot, 'sim-design-compare-'));
    try {
      const result = await runSimKit({
        ref: 'design/DESIGN-COMPARE-ON-ALTERNATIVES',
        seeds: [1, 2, 3],
        isolate: 'inline',
        isolationDeps: { lockParent: parent, portFree: async () => true },
        parent,
        publish: () => null,
        sourceHead: null,
      });
      if (result.receipt.why.length > 0) {
        return simWorldFailure(
          `Expected empty receipt.why, got ${JSON.stringify(result.receipt.why)}`,
          'SimKit receipt reported failure reasons',
        );
      }
      if (result.receipt.verdict !== 'green') {
        return simWorldFailure(
          `Expected green verdict, got ${result.receipt.verdict}`,
          'SimKit receipt verdict was not green',
        );
      }
      if (JSON.stringify(result.receipt.scenes) !== JSON.stringify(['DESIGN-COMPARE-ON-ALTERNATIVES'])) {
        return simWorldFailure(
          `Expected scenes ['DESIGN-COMPARE-ON-ALTERNATIVES'], got ${JSON.stringify(result.receipt.scenes)}`,
          'SimKit receipt scenes mismatch',
        );
      }
      const { runs, pass, failures } = result.receipt.totals;
      if (runs !== 3 || pass !== 3 || failures !== 0) {
        return simWorldFailure(
          `Expected totals {runs:3, pass:3, failures:0}, got ${JSON.stringify(result.receipt.totals)}`,
          'SimKit receipt totals mismatch',
        );
      }
      ctx.recorder.event('design-compare-on-alternatives.verified', { runs, pass, failures });
      return { ok: true };
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  },
}];
