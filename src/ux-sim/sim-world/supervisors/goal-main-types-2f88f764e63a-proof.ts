import { simWorldScenarios as portProofs } from './goal-main-types-f0f365a7dafb-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-2F88F764E63A-PROOF',
  title: 'Landing proof ports retain their verdict type',
  async run(ctx) {
    const proof = portProofs.find(scene => scene.id === 'GOAL-MAIN-TYPES-F0F365A7DAFB-PROOF');
    if (!proof) return simWorldFailure('Landing verdict port proof is missing');
    return proof.run(ctx);
  },
}];
