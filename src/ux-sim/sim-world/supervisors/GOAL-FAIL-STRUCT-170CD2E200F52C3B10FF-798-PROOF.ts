import { simWorldScenarios as opsScenarios } from '../ops/fail-struct-170cd2e200f52c3b10ff-798.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the same injected B-REVIEW failure through the contract's supervisors device.
// The underlying scene checks repeated intake, legacy promotion, and real-failure control.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...opsScenarios[0]!,
  id: 'GOAL-FAIL-STRUCT-170CD2E200F52C3B10FF-798-PROOF',
  title: 'B-REVIEW informational binding regression contract proof',
}];
