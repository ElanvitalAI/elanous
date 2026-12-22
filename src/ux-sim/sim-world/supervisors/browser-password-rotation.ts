// Contract proof delegates to the same real-entry browser scenes, each in its own vault universe.
import { join } from 'node:path';
import { simWorldScenarios as browserScenes } from '../browser/password-rotation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE-PROOF',
  title: 'Password rotation: fake site change, recovery revision, zero exposed values and three edges',
  async run(ctx) {
    for (const scene of browserScenes) {
      const outcome = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) });
      if (!outcome.ok) return outcome;
    }
    return { ok: true };
  },
}];
