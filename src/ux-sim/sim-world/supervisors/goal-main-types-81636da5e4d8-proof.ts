// Reuse the existing recovery proof for the identical five TypeScript failures.
import { simWorldScenarios as recoveryScenarios } from './goal-main-types-dedf23081c58-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-81636DA5E4D8-PROOF',
    title: 'Desktop fixture type recovery proof',
    run(ctx) {
      return recoveryScenarios[0]!.run(ctx);
    },
  },
];
