// Exercises landing decisions with simulated receipts and merge outcomes. A simulated green is not a live pregate receipt.
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53512-PROOF',
  title: 'The landing tick rejects stale, red and conflicting repairs before a same-head green',
  async run(ctx) {
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 53512, head: '3f2f7154532df722108cee29fe349ab86679fa80',
        receiptHead: 'c458eb65a020dc221b8f4f16a954c008831024e3',
        files: ['src/land-graph/train/pretsc-one-per-host.sim.test.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale: ${stale}` };

      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red: ${red}` };

      pr.focused = { pass: 11, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `conflict: ${conflict}` };

      delete world.hooks.landResult;
      pr.head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'New head accepted old receipt' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.53512', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true }
        : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
