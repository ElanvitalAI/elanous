import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as map } from '../supervisors/GOAL-RTCU-SKYDIVE-UMBRELLA-0424-PROOF.js';
import { simWorldScenarios as safety } from './RTCU-DEMO-SCENE-4-SIM-GREEN.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-SKYDIVE-UMBRELLA-0424',
  title: 'Umbrella map and shared safety gates',
  async run(ctx) {
    for (const scene of [map[0]!, safety[0]!]) {
      const universeRoot = join(ctx.universeRoot, scene.id);
      mkdirSync(universeRoot, { recursive: true });
      try {
        const result = await scene.run({ ...ctx, universeRoot, scenarioId: scene.id });
        if (!result.ok) return simWorldFailure(`${scene.id}: ${result.reason}`, result.diff ?? result.reason);
      } catch (error) {
        return simWorldFailure(`${scene.id} threw`, String(error));
      }
    }
    return { ok: true };
  },
}];
