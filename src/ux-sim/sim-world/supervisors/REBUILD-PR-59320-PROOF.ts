import { simWorldScenarios as original } from './spot-failed-hold-for-look.js';
import type { SimWorldScenario } from '../types.js';

// Re-run both source PR boundary scenes against the real doors in an isolated universe.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-59320-PROOF',
  title: 'Failed spot inspection is bounded and diagnostics keep no keys',
  async run(ctx) {
    for (const scene of original) {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
