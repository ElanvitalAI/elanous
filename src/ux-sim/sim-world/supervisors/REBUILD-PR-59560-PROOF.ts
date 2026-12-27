// Reuse the captain scene's real git/captain path and its independent-reader and lease boundaries.
import { simWorldScenarios as captainScenes } from '../fleet/captain-alone.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-59560-PROOF',
  title: 'A captain returns independently checked work and respects its boundaries',
  async run(ctx) {
    const scene = captainScenes.find(s => s.id === 'CAPTAIN-ALONE');
    if (!scene) return simWorldFailure('Missing captain alone scene');
    return scene.run(ctx);
  },
}];
