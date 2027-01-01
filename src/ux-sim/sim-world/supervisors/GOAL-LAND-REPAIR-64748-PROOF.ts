import { simWorldScenarios as leverageScenarios } from './GOAL-LAND-VALUE-LEVERAGE-ORDER-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64748-PROOF',
  title: 'The train preserves leverage order after selecting a fresh window',
  async run(ctx) {
    const scene = leverageScenarios.find(row => row.id === 'GOAL-LAND-VALUE-LEVERAGE-ORDER-PROOF');
    return scene ? scene.run(ctx) : simWorldFailure('Leverage proof is missing', 'GOAL-LAND-VALUE-LEVERAGE-ORDER-PROOF');
  },
}];
