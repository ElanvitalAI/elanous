import { simWorldScenarios as provenanceScenes } from './GOAL-FU-MAIN-E2B817F5F828060FF671-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-A85750D6CA51C62C1402440C-PROOF',
  title: 'State directory provenance ratchet remains green',
  async run(ctx) {
    // Reuse the real ratchet and isolated regression mutation, without changing the checkout.
    const proof = provenanceScenes.find(scene => scene.id === 'GOAL-FU-MAIN-E2B817F5F828060FF671-PROOF');
    if (!proof) return simWorldFailure('Provenance ratchet proof is missing', ctx.scenarioId);
    return proof.run(ctx);
  },
}];
