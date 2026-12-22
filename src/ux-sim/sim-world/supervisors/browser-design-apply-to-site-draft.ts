import { runSiteDraftScene } from '../../../../apps/pwa/src/test-devices/site-draft-sim.js';
import type { SimWorldScenario } from '../types';

export const simWorldScenarios: readonly SimWorldScenario[] = ['happy', 'missing', 'stale'].map(edge => ({
  id: edge === 'happy' ? 'GOAL-BROWSER-DESIGN-APPLY-TO-SITE-DRAFT-PROOF' : `BROWSER-DESIGN-APPLY-TO-SITE-DRAFT-${edge.toUpperCase()}`,
  title: `Canvas edit → native browser preview → draft diff: ${edge}`,
  async run(ctx) {
    try {
      await runSiteDraftScene(ctx.universeRoot, edge);
      ctx.recorder.event('design.site-draft', { edge, outcome: 'verified' });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}));
