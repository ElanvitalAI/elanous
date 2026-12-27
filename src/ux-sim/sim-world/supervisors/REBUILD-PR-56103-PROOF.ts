import { simWorldScenarios as financeScenarios } from '../fleet/finance-screen-and-gather.js';
import type { SimWorldScenario } from '../types.js';

/** Supervisor proof wrapper for the rebuilt PR #56103 behavior. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-56103-PROOF',
  title: 'Finance studio builds, screens and gathers while remaining customer-hidden',
  async run(ctx) {
    const finance = financeScenarios.find((scenario) => scenario.id === 'FINANCE-SCREEN-AND-GATHER');
    if (!finance) throw new Error('finance screen-and-gather scene is unavailable');
    return finance.run(ctx);
  },
}];
