import { simWorldScenarios as existingProof } from './goal-main-types-32d415164b45-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-AE9FCA594706-PROOF',
  title: 'Release cut scene rejects duplicate object properties',
  async run(ctx) {
    const proof = existingProof.find(scene => scene.id === 'GOAL-MAIN-TYPES-32D415164B45-PROOF');
    if (!proof) return simWorldFailure('Existing release cut type proof is missing');
    return proof.run(ctx);
  },
}];
