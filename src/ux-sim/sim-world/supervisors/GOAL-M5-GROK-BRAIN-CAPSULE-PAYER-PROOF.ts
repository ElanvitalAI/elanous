import { capsuleScenario } from './GROK-BRAIN-IN-CAPSULE-SUBAGENT.js';
import type { SimWorldScenario } from '../types.js';

// The cutoff is synthetic; no operating value changes. Lifecycle E2–E7 are n/a:
// these scenes exercise payer selection, not process lifecycle implementation.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  capsuleScenario('GOAL-M5-GROK-BRAIN-CAPSULE-PAYER-PROOF'),
];
