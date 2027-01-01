import { simWorldScenarios as reachScenarios } from './ops-value-reach-check.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62173-PROOF',
  title: 'Child state provenance and operating value reach',
  async run(ctx) {
    const scene = reachScenarios.find(item => item.id === 'OPS-VALUE-REACH-CHECK');
    if (!scene) return { ok: false, diff: 'Operating value reach scene missing' };
    return scene.run(ctx);
  },
}];
