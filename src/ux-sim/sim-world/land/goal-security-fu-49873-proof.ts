// Replay password rotation through the real companion tool and a synthetic browser.
import { simWorldScenarios as browserScenarios } from '../browser/password-rotation.js';
import type { SimWorldScenario } from '../types.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49873-PROOF',
  title: 'Synthetic password rotation and denied consent',
  async run(ctx) {
    for (const id of ['BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE-CHANGE', 'BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE-DENY']) {
      const scenario = browserScenarios.find(row => row.id === id);
      if (!scenario) return { ok: false, diff: `Missing browser scenario: ${id}` };
      const universeRoot = join(ctx.universeRoot, id);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
