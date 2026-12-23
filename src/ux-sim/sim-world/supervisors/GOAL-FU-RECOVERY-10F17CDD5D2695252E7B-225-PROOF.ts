import { runHostEnvSuspectedRegression } from '../ops/fail-struct-332d5c4357b7e9e429a7-265.js';
import type { SimWorldScenario } from '../types.js';

// The repair landed as #50598 (FAIL-STRUCT-332D5C4357B7E9E429A7-265): a shard
// attempt with no main, or a different main or check mode, is not a vote, so a
// host split recorded before that fix (PR #49359, msb1 green / spot red, every
// attempt main-less) no longer reopens as "Host environment suspected".
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-10F17CDD5D2695252E7B-225-PROOF',
    title: 'Prove a main-less host split does not reopen Host environment suspected',
    run: runHostEnvSuspectedRegression,
  },
];
