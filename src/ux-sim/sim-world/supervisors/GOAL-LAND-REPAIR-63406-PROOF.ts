import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as missionScenarios } from './mission-run-one-per-goal-rest-hq-atomic-claim-rest-u1.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63406-PROOF',
  title: 'HQ admission and the existing goal-file launch path work together',
  async run(ctx) {
    const scene = missionScenarios.find(item => item.id === 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM-REST-U1');
    if (!scene) return simWorldFailure('Missing HQ mission admission scenario');
    return scene.run(ctx);
  },
}];
