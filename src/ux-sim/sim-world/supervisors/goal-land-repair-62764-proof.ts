import { runGuardianSixFaults } from '../../../kit/guardian-stable/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62764-PROOF',
  title: 'Sustained demand raises one paid VM request without automatically starting a paid VM',
  async run(ctx) {
    ctx.readProduct('src/kit/guardian-stable/index.ts');
    const receipt = runGuardianSixFaults({ root: ctx.universeRoot, seed: ctx.seed, engine: ctx.engine === 'graph' ? 'graph' : 'legacy' });
    const cost = receipt.faults.filter(f => f.fault === 'cost');
    const actual = { allHandled: receipt.allHandled, autoPaidVmLaunched: receipt.autoPaidVmLaunched, count: cost.length,
      escalated: cost[0]?.escalated, outcome: cost[0]?.outcome, allowed: cost[0]?.permission.allowed, verdict: cost[0]?.permission.verdict };
    ctx.recorder.event('guardian:land-repair-62764', actual);
    const ok = actual.allHandled === true && actual.autoPaidVmLaunched === 0 && actual.count === 1 && actual.escalated === 1 &&
      actual.outcome === 'hand-raised' && actual.allowed === false && actual.verdict === 'escalate-hand-raise';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
