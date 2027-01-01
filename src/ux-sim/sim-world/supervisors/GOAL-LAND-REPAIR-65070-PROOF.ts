import { simWorldScenarios as legacy } from './ORGANS-JUDGED-BY-EFFECT.js';
import { simWorldScenarios as scoped } from './cause-elsewhere-a951a92017.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65070-PROOF',
  title: 'Legacy audit goals and target-scoped recovery both work',
  async run(ctx) {
    const previous = await legacy[0]!.run(ctx);
    if (!previous.ok) return previous;
    return scoped[0]!.run(ctx);
  },
}];
