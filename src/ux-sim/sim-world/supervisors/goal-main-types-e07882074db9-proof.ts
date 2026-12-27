import { simWorldScenarios as casingScenarios } from './goal-main-types-83fd541add4b-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-E07882074DB9-PROOF',
    title: 'Verify shipped review scene module casing',
    async run(ctx) {
      const proof = casingScenarios.find((scenario) => scenario.id === 'GOAL-MAIN-TYPES-83FD541ADD4B-PROOF');
      if (!proof) return simWorldFailure('missing-casing-proof', 'The casing proof scenario is missing');
      return proof.run(ctx);
    },
  },
];
