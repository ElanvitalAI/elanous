import { simWorldScenarios as landScenarios } from '../land/goal-post-land-core-59418-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61135-PROOF',
  title: 'Fleet salvage checks and the unchanged-input boundary work together',
  async run(ctx) {
    const scene = landScenarios.find(row => row.id === 'GOAL-POST-LAND-CORE-59418-PROOF');
    if (!scene) return simWorldFailure('land-proof-missing', 'The fleet salvage proof is missing');
    return scene.run(ctx);
  },
}];
