import { simWorldScenarios as scenes } from './HOST-TOLD-WHEN-A-SCREEN-IS-LOST.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-67208-PROOF',
  title: 'Lost screens retain notifications and status after restart',
  async run(ctx) {
    return scenes[0]!.run(ctx);
  },
}];
