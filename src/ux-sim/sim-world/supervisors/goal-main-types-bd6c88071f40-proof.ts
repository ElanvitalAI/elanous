import { simWorldScenarios as existing } from './goal-main-types-3a3e2adcdd46-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-BD6C88071F40-PROOF',
  title: 'Main type recovery: partial train evidence',
  async run(ctx) {
    const scene = existing.find(row => row.id === 'GOAL-MAIN-TYPES-3A3E2ADCDD46-PROOF');
    if (!scene) return simWorldFailure('expected existing train proof, observed missing');
    return scene.run(ctx);
  },
}];
