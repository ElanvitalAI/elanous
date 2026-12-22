import { runHostEnvSuspectedRegression } from '../ops/fail-struct-332d5c4357b7e9e429a7-265.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-332D5C4357B7E9E429A7-265-PROOF',
    title: 'Prove Host environment suspected does not fire across main, mode, or infra failures',
    run: runHostEnvSuspectedRegression,
  },
];
