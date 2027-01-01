// GOAL-LAND-REPAIR-65022-PROOF — #65022's recovery placement proof after merging main.
// Changes: tests only — pins the existing recovery scene through the product's nodePlace path after main's newer fleet-conductor code.
import { simWorldScenarios as recoveryScenarios } from './goal-fu-recovery-17808180ce7c0cdfc556-5571-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = recoveryScenarios.map(scenario => ({
  ...scenario,
  id: 'GOAL-LAND-REPAIR-65022-PROOF',
  title: 'Recovery placement remains green after main is merged',
}));
