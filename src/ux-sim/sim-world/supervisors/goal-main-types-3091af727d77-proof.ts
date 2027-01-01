// Run the existing policy type-check and real nightly-desk reach scene for this cell.
import { simWorldScenarios as policyProof } from './goal-main-types-61f32433f232-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-3091AF727D77-PROOF',
  title: 'The reach scene supplies the required hourly policy',
  async run(ctx) {
    const proof = policyProof.find(scene => scene.id === 'GOAL-MAIN-TYPES-61F32433F232-PROOF');
    if (!proof) return simWorldFailure('The existing policy proof is missing');
    return await proof.run(ctx);
  },
}];
