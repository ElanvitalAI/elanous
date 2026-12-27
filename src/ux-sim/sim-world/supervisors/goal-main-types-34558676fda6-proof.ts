// GOAL-MAIN-TYPES-34558676FDA6-PROOF — SimWorldScenarioContext provides required readProduct
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-34558676FDA6-PROOF',
    title: 'SimWorldScenarioContext provides the required product reader',
    async run(ctx) {
      if (typeof ctx.readProduct !== 'function') {
        return simWorldFailure('kernel context has no product reader', 'required product reader missing');
      }
      ctx.recorder.event('main-types.context-contract', {
        requiredReader: 'readProduct',
        available: true,
      });
      return { ok: true };
    },
  },
];
