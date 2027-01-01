import { simWorldScenarios as recovery } from './goal-fu-recovery-b670f6a4ce8a5968a20f-20303-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64553-PROOF',
  title: 'Split graph proof survives delivery and recovery',
  run: recovery[0]!.run,
}];
