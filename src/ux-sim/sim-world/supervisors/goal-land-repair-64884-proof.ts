import { simWorldScenarios as recoveryScenarios } from './goal-case-repair-9410f9ba-18766-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64884-PROOF',
  title: 'A dead main typecheck owner can be recovered without concurrent execution',
  async run(ctx) {
    const recovery = recoveryScenarios.find((scene) => scene.id === 'GOAL-CASE-REPAIR-9410F9BA-18766-1-PROOF');
    if (!recovery) return simWorldFailure('Recovery scene missing', 'Cannot measure typecheck lock recovery');
    return recovery.run(ctx);
  },
}];
