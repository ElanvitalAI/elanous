import { runHostEnvSuspectedRegression } from './fail-struct-332d5c4357b7e9e429a7-265.js';
import type { SimWorldScenario } from '../types.js';

// The repair already landed on main as #50598 (FAIL-STRUCT-332D5C4357B7E9E429A7-265):
// train.shard-attempt votes are scoped by (shard, carsKey, main, mode) and infra/main-less rows are excluded.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-332D5C4357B7E9E429A7-265',
    title: 'Verify Host environment suspected is already fixed on main',
    run: runHostEnvSuspectedRegression,
  },
];
