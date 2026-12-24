import { simWorldScenarios as repairScenarios } from '../supervisors/GOAL-M5-LAND-REPAIR-ORGAN-OUTPUT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// Keep the land contract bound to the existing real-entrance proof, rather than
// duplicating its fake boundaries and literal assertions in a second scene.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50195-PROOF',
  title: 'Land repair review findings through the real entrance',
  async run(ctx) {
    const proof = repairScenarios.find(s => s.id === 'GOAL-M5-LAND-REPAIR-ORGAN-OUTPUT-PROOF');
    if (!proof) throw new Error('The land repair real-entrance proof is missing');
    return proof.run(ctx);
  },
}];
