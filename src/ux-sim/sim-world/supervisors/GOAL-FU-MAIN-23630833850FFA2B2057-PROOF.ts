import { simWorldScenarios as relayScenarios } from './GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-23630833850FFA2B2057-PROOF',
  title: 'The recorded relay quota fallback scene passes',
  async run(ctx) {
    const scene = relayScenarios.find(row => row.id === 'GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF');
    if (!scene) return simWorldFailure('Recorded relay quota fallback scene is missing', 'missing-scene');
    return scene.run(ctx);
  },
}];
