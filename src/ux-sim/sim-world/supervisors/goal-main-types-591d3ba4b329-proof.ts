import { simWorldScenarios as existing } from './goal-main-types-2a4015bd1d91-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-591D3BA4B329-PROOF',
  title: 'Desktop fixtures provide the required product reader',
  async run(ctx) {
    const scene = existing.find((entry) => entry.id === 'GOAL-MAIN-TYPES-2A4015BD1D91-PROOF');
    if (!scene) return simWorldFailure('Existing typecheck proof is missing', 'missing-proof');
    return scene.run(ctx);
  },
}];
