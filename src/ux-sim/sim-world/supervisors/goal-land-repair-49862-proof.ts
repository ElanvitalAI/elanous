// LAND-REPAIR-49862 — register the existing recovery proof under the supervisor cell ref.
// The ops scenario runs the real release-loop regression in isolated fake git universes;
// this supervisor entry keeps the cell's declared proof ref aligned with that test.
import { simWorldScenarios as recoveryScenarios } from '../ops/fu-main-0e84f1bc9be75c438b8a.js';
import type { SimWorldScenario } from '../types.js';

const recoveryScenario = recoveryScenarios[0];
if (!recoveryScenario) throw new Error('LAND-REPAIR-49862 recovery scenario is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49862-PROOF',
  title: 'LAND-REPAIR-49862: release recovery edge path passes its focused regression',
  run: recoveryScenario.run,
}];
