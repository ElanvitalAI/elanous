import { simWorldScenarios as sourceScenarios } from './goal-main-types-15008a51daf2-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-59252-PROOF',
  title: 'Original recovery type and loop proof remains green',
  async run(ctx) {
    const source = sourceScenarios.find(scene => scene.id === 'GOAL-MAIN-TYPES-15008A51DAF2-PROOF');
    return source ? source.run(ctx) : simWorldFailure('source proof missing', 'GOAL-MAIN-TYPES-15008A51DAF2-PROOF');
  },
}];
