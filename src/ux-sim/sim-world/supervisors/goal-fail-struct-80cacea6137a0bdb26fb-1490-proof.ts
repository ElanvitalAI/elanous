import { simWorldScenarios as landedScenes } from '../ops/fail-struct-80cacea6137a0bdb26fb-1490.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the landed cheap-check binding regression: it verifies the repaired
// B-CHEAP-CHECK binding places spot workers with zero canary/failure rows,
// keeps real cheap-check requirements (gate_mirror) enforced, and pins edge E1 —
// reverting cheap-check.bundle to B-HAND reproduces the exact incident alarm
// and failure row.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...landedScenes[0]!,
  id: 'GOAL-FAIL-STRUCT-80CACEA6137A0BDB26FB-1490-PROOF',
}];
