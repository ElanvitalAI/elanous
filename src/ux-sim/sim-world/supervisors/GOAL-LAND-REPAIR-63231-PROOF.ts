import { simWorldScenarios as healthScenes } from '../nexus/apps-health-on-card.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63231-PROOF',
  title: 'App health survives an asynchronous list and server restart',
  run: ctx => healthScenes[0]!.run(ctx),
}];
