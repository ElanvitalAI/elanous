// Reuse the recovery scene so this proof enters the real harvest and inbox paths.
import { simWorldScenarios as recovery } from './goal-fu-recovery-e4713d6cee1547275513-19972-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...recovery[0]!,
  id: 'GOAL-LAND-REPAIR-64199-PROOF',
  title: 'Harvest ignores quoted refusals and tolerates unreferenced inbox rows',
}];
