import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as scenes } from './review-loop.js';

// Replay the same synthetic events and literal assertions as the main gate, with separate ledgers.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-REVIEW-LOOP-SIM-SCENES-PROOF',
  title: 'Review dispatch, fallback, settlement and stale-head recovery',
  async run(ctx) {
    for (const scene of scenes) {
      const result = await scene.run({ ...ctx, scenarioId: scene.id, universeRoot: join(ctx.universeRoot, scene.id) });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
