import { simWorldScenarios as proofAmendScenarios } from '../ops/checklist-proof-amend.js';
import type { SimWorldScenario } from '../types.js';

// The contract references this supervisor scene; exercise the same real checklist doors as the ops scene.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...proofAmendScenarios[0]!,
  id: 'GOAL-CHECKLIST-PROOF-AMEND-PROOF',
}];
