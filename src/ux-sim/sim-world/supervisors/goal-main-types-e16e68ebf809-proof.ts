import { simWorldScenarios as guardianProof } from './REBUILD-PR-51650-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-E16E68EBF809-PROOF',
  title: 'Guardian proof typechecks',
  async run(ctx) {
    const scene = guardianProof.find(item => item.id === 'REBUILD-PR-51650-PROOF');
    if (!scene) return simWorldFailure('guardian proof missing', 'REBUILD-PR-51650-PROOF was not registered');
    return scene.run(ctx);
  },
}];
