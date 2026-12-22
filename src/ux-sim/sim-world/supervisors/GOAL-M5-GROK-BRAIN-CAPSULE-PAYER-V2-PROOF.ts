import { capsuleScenario } from './GROK-BRAIN-IN-CAPSULE-SUBAGENT.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  capsuleScenario('GOAL-M5-GROK-BRAIN-CAPSULE-PAYER-V2-PROOF'),
  capsuleScenario('GOAL-M5-GROK-BRAIN-CAPSULE-PAYER-V2-PROOF-CLOSED', 'closed'),
  capsuleScenario('GOAL-M5-GROK-BRAIN-CAPSULE-PAYER-V2-PROOF-RESET', 'reset'),
];
