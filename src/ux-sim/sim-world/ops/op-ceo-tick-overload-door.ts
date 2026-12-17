import { simWorldScenarios as proofs } from '../supervisors/goal-op-ceo-tick-overload-door-proof.js';
import type { SimWorldScenario } from '../types.js';

// Share the contract's real tick, isolated health files and literal outbound order checks.
const proof = proofs.find(scene => scene.id === 'GOAL-OP-CEO-TICK-OVERLOAD-DOOR-PROOF');
if (!proof) throw new Error('Missing CEO tick overload supervisor proof');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...proof,
  id: 'OP-CEO-TICK-OVERLOAD-DOOR',
  title: 'CEO tick routes the top three HQ load causes and reserves standby for reboot or unresponsiveness',
}];
