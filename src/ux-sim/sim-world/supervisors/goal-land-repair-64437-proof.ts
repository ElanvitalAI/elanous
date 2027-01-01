import { simWorldScenarios as restScenarios } from '../nexus/rule-rests-for-today.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64437-PROOF',
  title: 'A rule rests, records events, and resumes without losing its actions',
  async run(ctx) {
    const scene = restScenarios.find((item) => item.id === 'RULE-RESTS-FOR-TODAY');
    if (!scene) return simWorldFailure('Expected the event-rule rest scenario; it was not registered');
    return scene.run(ctx);
  },
}];
