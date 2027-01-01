// GOAL-MAIN-TYPES-D7310DC2D07F-PROOF — Cheap-check assertions use the structured recorder event contract.
// This proof scene delegates to the existing real-path land scene so the evidence does not copy product logic.
import { simWorldScenarios as cheapCheckScenarios } from '../land/CHEAP-CHECK-ENDS-IN-TIME.js';
import type { SimWorldScenario } from '../types.js';

const cheapCheckScenario = cheapCheckScenarios[0];
if (!cheapCheckScenario) throw new Error('CHEAP-CHECK-ENDS-IN-TIME proof scenario is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-D7310DC2D07F-PROOF',
    title: 'Cheap-check assertions use the structured recorder event contract',
    async run(ctx) {
      return cheapCheckScenario.run(ctx);
    },
  },
];
