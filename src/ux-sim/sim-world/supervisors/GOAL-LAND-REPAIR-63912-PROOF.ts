import { simWorldScenarios as trainScenes } from './heal-fix-train-manager-stage-land-2612300758.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63912-PROOF',
  title: 'A broken train ledger remains visible and only its prescription rests',
  async run(ctx) {
    const scene = trainScenes.find(s => s.id === 'HEAL-FIX-TRAIN-MANAGER-STAGE-LAND-2612300758');
    if (!scene) return simWorldFailure('Train-manager repair scene is missing');
    return scene.run(ctx);
  },
}];
