// Run the existing real judge tick and its target-file type check in this cell's universe.
import { simWorldScenarios as judgeScenarios } from '../judge/LANDED-RECEIPT-FROM-THE-TICK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-70E972FF3ABB-PROOF',
  title: 'Landed receipt scene has no type errors',
  async run(ctx) {
    const scene = judgeScenarios.find(s => s.id === 'LANDED-RECEIPT-FROM-THE-TICK');
    if (!scene) return simWorldFailure('The landed receipt scene is missing');
    return scene.run(ctx);
  },
}];
