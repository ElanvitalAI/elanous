// The contract joins the shipped desk's real two-server trip to the shipped judge's main-receipt checks.
import { simWorldScenarios as trip } from './ONE-MAIN-TRIP-RECEIPTS.js';
import { simWorldScenarios as judge } from './landed-receipt-after-later-change.js';
import { simWorldScenarios as parts } from './main-receipt-keeps-every-part.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-CELLS-MEASURED-ON-ONE-MAIN',
  title: 'Landed cells share a two-server main measurement',
  async run(ctx) {
    const failures: string[] = [];
    for (const [condition, scenario] of [
      ['C1/E1 two-server shared trip', trip[0]!],
      ['C1/E1/U1 desk receipts read by judge', judge[0]!],
      ['E1/U1 missing parts, deleted tests, revert and security', parts[0]!],
    ] as const) {
      const result = await scenario.run(ctx);
      ctx.recorder.event('landed-cells-contract', { condition, ok: result.ok });
      if (result.ok !== true) failures.push(`${condition}: ${result.diff ?? 'scenario failed'}`);
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
