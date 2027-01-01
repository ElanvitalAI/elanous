import { simWorldScenarios as conflictScenes } from './case-repair-5535cdb6-22247-1-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65892-PROOF',
  title: 'Conflict details survive alongside existing startup behavior',
  async run(ctx) {
    return conflictScenes[0]!.run(ctx);
  },
}];
