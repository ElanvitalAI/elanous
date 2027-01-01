import { simWorldScenarios as losses } from './host-reports-screen-connections.js';
import { simWorldScenarios as motion } from './HUE-MOTION-WAKES-THE-SCREEN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62833-PROOF',
  title: 'The door reports lost screens and still responds to motion',
  async run(ctx) {
    const loss = await losses[0]!.run(ctx);
    if (!loss.ok) return loss;
    return motion[0]!.run(ctx);
  },
}];
