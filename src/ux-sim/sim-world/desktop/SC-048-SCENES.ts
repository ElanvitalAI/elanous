import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as chat } from './rtcu-chat-voice-screen-entry.js';
import { simWorldScenarios as tour } from './RTCU-GUIDED-TOUR-RECIPE.js';
import { simWorldScenarios as umbrella } from './RTCU-SKYDIVE-UMBRELLA-0424.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SC-048-SCENES',
  title: 'Chat, umbrella, and guided tour',
  async run(ctx) {
    for (const scene of [chat[0]!, umbrella[0]!, tour[0]!]) {
      const universeRoot = join(ctx.universeRoot, scene.id);
      mkdirSync(universeRoot, { recursive: true });
      try {
        const result = await scene.run({ ...ctx, universeRoot, scenarioId: scene.id });
        if (!result.ok) return simWorldFailure(`${scene.id}: ${result.reason}`, result.diff ?? result.reason);
        ctx.recorder.event('sc048.scene', { id: scene.id, ok: true });
      } catch (error) {
        return simWorldFailure(`${scene.id} threw`, String(error));
      }
    }
    return { ok: true };
  },
}];
