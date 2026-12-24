import { join } from 'node:path';
import { simWorldScenarios as browser } from '../browser/BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE.js';
import { simWorldScenarios as desktop } from '../desktop/win-doctor-rust-states.js';
import { simWorldScenarios as fleet } from '../fleet/repair-pushed-asks-for-the-check.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-21173A22227A-PROOF',
  title: 'The three repaired scenes exercise their real paths',
  async run(ctx) {
    for (const scene of [...browser, ...desktop, ...fleet]) {
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) });
      if (!result.ok) return result;
      ctx.recorder.event('scene-passed', { scene: scene.id });
    }
    return { ok: true };
  },
}];
