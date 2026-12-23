import { simWorldScenarios as landed } from '../ops/fail-struct-e878aab4b5eff76086c0-293.js';
import type { SimWorldScenario } from '../types.js';

// The repair landed as #50515: a GREEN receipt measured on an older main
// must not classify a newer-base RED as a host-environment failure, while a
// same-base GREEN/RED still retries the host. This cell contract re-exports
// that landed scene under the recovery id.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    ...landed[0]!,
    id: 'GOAL-FU-RECOVERY-E878AAB4B5EFF76086C0-293-PROOF',
    title: 'Prove a stale-base GREEN does not mark a newer RED as host-environment',
  },
];
