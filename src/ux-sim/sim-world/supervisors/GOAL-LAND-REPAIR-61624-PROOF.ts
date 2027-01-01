import { simWorldScenarios as cleanup } from '../ops/finished-folders-know-the-house.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Exercise the real cleanup preview in a disposable house, through both names and a separate test house. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61624-PROOF',
  title: 'Finished folder cleanup recognizes both names of the operating house',
  async run(ctx) {
    const scene = cleanup.find(row => row.id === 'FINISHED-FOLDERS-KNOW-THE-HOUSE');
    if (!scene) return simWorldFailure('Cleanup scenario is missing');
    return scene.run(ctx);
  },
}];
