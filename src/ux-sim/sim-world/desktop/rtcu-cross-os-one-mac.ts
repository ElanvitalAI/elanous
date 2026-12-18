// The release cell uses its own scene ID; reuse the complete cross-OS proof without duplicating its assertions.
import { simWorldScenarios as proofScenarios } from './goal-rtcu-cross-os-one-mac-proof.js';
import type { SimWorldScenario } from '../types.js';

const proof = proofScenarios.find(scenario => scenario.id === 'GOAL-RTCU-CROSS-OS-ONE-MAC-PROOF');
if (!proof) throw new Error('Cross-OS one-Mac proof scenario is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...proof,
  id: 'RTCU-CROSS-OS-ONE-MAC',
}];
