import { simWorldScenarios as unprobedScenarios } from './land-repair-64558-unprobed-caps-ok.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-64558-C2',
  title: 'Unprobed Windows capabilities contract',
  async run(ctx) {
    const scene = unprobedScenarios.find(entry => entry.id === 'LAND-REPAIR-64558-UNPROBED-CAPS-OK');
    if (!scene) return simWorldFailure('Unprobed capability scene is missing');
    return scene.run(ctx);
  },
}];
