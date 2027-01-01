import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as installer } from '../ops/mac-service-other-home-ask.js';
import type { SimWorldScenario } from '../types.js';

// The land receipts below are simulated inputs, not evidence of a real pregate run.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58155-PROOF',
  title: 'The launchd repair and same-head landing admission',
  async run(ctx) {
    const installed = await installer[0]!.run(ctx);
    if (!installed.ok) return installed;

    for (const outcome of ['no-receipt', 'stale-head', 'baseline-failing-focused', 'merge-conflict', 'landed'] as const) {
      const world = new LandWorld(ctx.seed, outcome === 'merge-conflict'
        ? { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) } : {});
      try {
        const pr = world.add({
          number: 58155,
          files: ['src/nexus/install/launchd.ts', 'src/ux-sim/sim-world/ops/mac-service-other-home-ask.ts'],
          ...(outcome === 'stale-head' && { receiptHead: 'a'.repeat(40) }),
          ...(outcome === 'baseline-failing-focused' && { focused: { pass: 1, fail: 1 } }),
        });
        if (outcome === 'no-receipt') pr.receiptHead = undefined;
        await world.tick();
        await world.tick();
        const merged = world.merges.get(pr.number) ?? 0;
        const actual = merged ? 'landed' : world.lastClass(pr.number);
        ctx.recorder.event('land.launchd-repair.admission', { outcome, actual, merged });
        if (actual !== outcome || merged !== (outcome === 'landed' ? 1 : 0) || world.violations.length) {
          return { ok: false, reason: 'Unexpected simulated landing decision', diff: JSON.stringify({ outcome, actual, merged, violations: world.violations }) };
        }
      } finally {
        world.dispose();
      }
    }
    return { ok: true };
  },
}];
