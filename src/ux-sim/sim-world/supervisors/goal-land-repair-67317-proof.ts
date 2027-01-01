import { join } from 'node:path';
import { simWorldScenarios as explanationScenes } from './goal-case-repair-e8a37653-22698-1-proof.js';
import { simWorldScenarios as blockerScenes } from './goal-case-repair-e7fdadd5-12969-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-67317-PROOF',
  title: 'Repair explanations and existing shipment failures stay visible',
  async run(ctx) {
    for (const [name, scene] of [['explanation', explanationScenes[0]], ['shipment-failure', blockerScenes[0]]] as const) {
      if (!scene) return simWorldFailure(`Expected ${name} scenario; observed missing scenario.`);
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, name) });
      ctx.recorder.event('repair-proof', { name, ok: result.ok });
      if (!result.ok) return simWorldFailure(`${name}: ${result.diff}`, result.reason);
    }
    return { ok: true };
  },
}];
