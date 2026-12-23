import { proveStaleSweep } from '../supervisors/immune-decision-card-stale-sweep.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-DECISION-CARD-STALE-SWEEP',
  title: 'Expired decision cards are withdrawn with a cleanup row',
  async run(ctx) {
    await proveStaleSweep(ctx.universeRoot, 'GOAL-IMMUNE-DECISION-CARD-STALE-SWEEP-PROOF');
    return { ok: true };
  },
}];
