import { simWorldScenarios as presentScenarios } from './land-62960-present-behavior.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-62960-C2',
  title: 'Union resolution regression on present main',
  async run(ctx) {
    const present = presentScenarios.find(scene => scene.id === 'LAND-62960-PRESENT-BEHAVIOR');
    if (!present) return simWorldFailure('Present-head behavior scene is missing');
    return present.run(ctx);
  },
}];
