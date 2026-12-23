import { simWorldScenarios as recoveryScenarios } from '../ops/fail-struct-0cc46467bce1c4e24b0e-28.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the live regression, not a canned GREEN: it drives director-catch and
// main refresh through the historical moved-tip and genuinely overdue cases.
const recovery = recoveryScenarios.find(s => s.id === 'FAIL-STRUCT-0CC46467BCE1C4E24B0E-28');
if (!recovery) throw new Error('Missing stale-main recovery regression');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...recovery,
  id: 'GOAL-FU-RECOVERY-0CC46467BCE1C4E24B0E-28-PROOF',
}];
