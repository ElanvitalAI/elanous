// The same declaration failure was repaired and covered by MAIN-TYPES-C94E9EB4888B.
// Register that real compiler-path proof under this cell's evidence identity too.
import { simWorldScenarios as dockScenarios } from './goal-main-types-c94e9eb4888b-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-1B4832C4AAFE-PROOF',
    title: 'TerminalChatDock lazy declaration remains nameable',
    async run(ctx) {
      const dockProof = dockScenarios.find((scene) => scene.id === 'GOAL-MAIN-TYPES-C94E9EB4888B-PROOF');
      if (!dockProof) return simWorldFailure('TerminalChatDock declaration proof is missing', 'proof-missing');
      return dockProof.run(ctx);
    },
  },
];
