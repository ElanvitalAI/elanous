import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as facts } from './DESK-HOST-SLOTS-FROM-FACTS.js';
import { simWorldScenarios as caps } from './COREFIX-50461.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54521-PROOF',
  title: 'Merged host slot behavior and same-head landing admission',
  async run(ctx) {
    for (const scenario of [facts[0]!, caps[0]!]) {
      const result = await scenario.run(ctx);
      if (!result.ok) return result;
    }
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54521, files: ['src/kit/gate-desk/host-slots.ts'] });
      delete pr.receiptHead;
      await world.tick();
      if (world.lastClass(54521) !== 'no-receipt' || world.merges.size) return { ok: false, diff: 'Missing receipt must wait' };
      pr.receiptHead = 'a'.repeat(40);
      await world.tick();
      if (world.lastClass(54521) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Stale receipt must refuse' };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 2, fail: 1 };
      await world.tick();
      if (world.lastClass(54521) !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: 'Red focused result must refuse' };
      pr.focused = { pass: 2, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(54521) !== 'merge-conflict' || world.merges.size) return { ok: false, diff: 'Merge conflict must refuse' };
      delete world.hooks.landResult;
      pr.head = 'b'.repeat(40);
      pr.receiptHead = pr.head;
      await world.tick();
      ctx.recorder.event('land.repair', { merges: world.merges.get(54521), violations: world.violations });
      return world.merges.get(54521) === 1 && !world.violations.length
        ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
