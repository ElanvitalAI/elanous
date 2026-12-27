// Run the recorded casing proof itself; this scene does not claim a counterfactual repair test.
import { simWorldScenarios as recordedScenarios } from './goal-main-types-e199dd08ccad-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-4DAC2EFA38B6922B1B1F-PROOF',
  title: 'The recorded main casing proof runs green',
  async run(ctx) {
    const recorded = recordedScenarios.find((scene) => scene.id === 'GOAL-MAIN-TYPES-E199DD08CCAD-PROOF');
    if (!recorded) return simWorldFailure('missing-recorded-scenario', 'GOAL-MAIN-TYPES-E199DD08CCAD-PROOF was not found');
    return recorded.run(ctx);
  },
}];
