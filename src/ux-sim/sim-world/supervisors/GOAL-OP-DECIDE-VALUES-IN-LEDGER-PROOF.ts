import { simWorldScenarios as proofs } from '../ops/op-decide-values-in-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...proofs[0]!,
  id: 'GOAL-OP-DECIDE-VALUES-IN-LEDGER-PROOF',
}];
