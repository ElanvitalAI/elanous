// Simulated receipts exercise landing policy; they do not establish a live pregate result.
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54044-PROOF',
  title: 'The repaired PR requires a passing receipt for its current head',
  async run(ctx) {
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54044, head: 'aa28cf80fddf7e6fbb787911b0fd6750f74525a3',
        receiptHead: '32c3afe21f80bea686ab3456e9da015c48949742',
        files: ['src/ux-sim/sim-world/supervisors/GOAL-TRAIN-REVIEW-HOLD-NONSEC-FAIL-PROOF.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale: ${stale}` };

      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red: ${red}` };

      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `conflict: ${conflict}` };

      delete world.hooks.landResult;
      pr.head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Old receipt accepted for new head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.54044', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
