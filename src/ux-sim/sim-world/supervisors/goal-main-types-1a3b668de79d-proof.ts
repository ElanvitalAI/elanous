import { simWorldScenarios as fixtureProofs } from './goal-main-types-6dc538a3b64e-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-1A3B668DE79D-PROOF',
  title: 'Verify required scenario context product readers',
  async run(ctx) {
    const proof = fixtureProofs.find((scenario) => scenario.id === 'GOAL-MAIN-TYPES-6DC538A3B64E-PROOF');
    if (!proof) return simWorldFailure('required scenario context fixture proof is missing');
    return proof.run(ctx);
  },
}];
