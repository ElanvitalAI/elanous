import { simWorldScenarios as rehearsalScenarios } from '../land/goal-post-land-core-59005-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62082-PROOF',
  title: 'Both captain rehearsal paths survive the landing repair',
  async run(ctx) {
    const scene = rehearsalScenarios.find(row => row.id === 'GOAL-POST-LAND-CORE-59005-PROOF');
    if (!scene) return simWorldFailure('rehearsal proof is missing', 'GOAL-POST-LAND-CORE-59005-PROOF');
    return scene.run(ctx);
  },
}];
