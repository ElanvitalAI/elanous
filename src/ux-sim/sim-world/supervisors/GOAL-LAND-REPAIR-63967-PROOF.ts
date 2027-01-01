import { simWorldScenarios as scenes } from './heal-fix-train-manager-stage-land-2612300758-rest-open.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63967-PROOF',
  title: 'A failed stage-land task rests without stopping another task',
  async run(ctx) {
    const scene = scenes.find(s => s.id === 'HEAL-FIX-TRAIN-MANAGER-STAGE-LAND-2612300758-REST-OPEN');
    if (!scene) return simWorldFailure('Train-manager stage-land scene is missing');
    return scene.run(ctx);
  },
}];
