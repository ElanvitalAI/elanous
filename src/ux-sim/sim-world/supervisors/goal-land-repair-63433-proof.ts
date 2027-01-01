import { simWorldScenarios as numbersScenarios } from '../nexus/apps-numbers-visits-speed.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63433-PROOF',
  title: 'App request metrics accept the existing millisecond clock',
  async run(ctx) {
    const scenario = numbersScenarios.find(row => row.id === 'APPS-NUMBERS-VISITS-SPEED');
    if (!scenario) return { ok: false, diff: 'App numbers scenario is missing' };
    return scenario.run(ctx);
  },
}];
