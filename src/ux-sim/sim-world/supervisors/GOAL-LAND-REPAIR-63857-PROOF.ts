import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as recoveryScenarios } from './FU-MAIN-BC9B9B79615B2847D906-REST-REMAINING.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63857-PROOF',
  title: 'The recovery measurement follows the asynchronous scenario contract',
  async run(ctx) {
    const result = recoveryScenarios[0]!.run(ctx);
    if (!(result instanceof Promise)) {
      return { ok: false, reason: 'scenario-did-not-return-promise', diff: 'Expected a promise from the recovery scenario.' };
    }
    return await result;
  },
}];
