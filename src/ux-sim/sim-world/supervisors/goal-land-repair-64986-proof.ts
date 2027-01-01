import { simWorldScenarios as repairedScene } from './cause-elsewhere-8f8b4fcd15.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64986-PROOF',
  title: 'The repaired capsule supervisor keeps shipment SSH and type-check fixtures green',
  async run(ctx) {
    const result = await repairedScene[0]!.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('land.repair.64986', { repairedScene: 'CAUSE-ELSEWHERE-8F8B4FCD15' });
    return result;
  },
}];
