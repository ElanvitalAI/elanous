import { equal } from 'node:assert/strict';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as phone } from '../desktop/phone-relay-paseo.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46273-PROOF',
  title: 'The CLI relay link works and only a clean same-head receipt admits #46273',
  async run(ctx) {
    const relay = await phone[0]!.run(ctx);
    if (!relay.ok) return relay;

    for (const outcome of ['stale-head', 'baseline-failing-focused', 'merge-conflict', 'landed']) {
      const world = new LandWorld(ctx.seed, outcome === 'merge-conflict'
        ? { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) } : {});
      try {
        const pr = world.add({
          number: 46273, files: ['src/cli/phone-link.ts'],
          ...(outcome === 'stale-head' && { receiptHead: 'b33d7faf084495c2aafec48290fbd468294ca105' }),
          ...(outcome === 'baseline-failing-focused' && { focused: { pass: 13, fail: 1 } }),
        });
        await world.tick();
        const merged = world.merges.get(pr.number) ?? 0;
        const observed = merged ? 'landed' : world.lastClass(pr.number);
        ctx.recorder.event('land.phone-relay.admission', { observed, merged });
        equal(observed, outcome);
        equal(merged, outcome === 'landed' ? 1 : 0);
        equal(world.violations.length, 0);
      } finally {
        world.dispose();
      }
    }
    return { ok: true };
  },
}];
