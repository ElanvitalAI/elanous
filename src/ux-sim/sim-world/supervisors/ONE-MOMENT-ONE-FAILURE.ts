import { simWorldScenarios as landed } from './GOAL-ONE-MOMENT-ONE-FAILURE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    ...landed[0]!,
    id: 'ONE-MOMENT-ONE-FAILURE',
  },
];
