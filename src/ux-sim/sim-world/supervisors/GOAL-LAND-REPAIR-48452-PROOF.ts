import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48452-PROOF',
  title: 'Child host pregate repair lands only with a green receipt for the current head',
  async run(ctx) {
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 48452,
        files: [
          'src/ux-sim/sim-world/harness/child-harness-pregate-from-host-2.ts',
          'src/ux-sim/sim-world/land/child-harness-pregate-from-host.ts',
        ],
        receiptHead: 'ac577fd4d8e1d453ee61b95b71973033ec03279a',
      });
      await world.tick();
      const stale = world.lastClass(48452);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, diff: 'Expected stale-head refusal, got ' + stale };
      }
      pr.receiptHead = pr.head;
      pr.focused = { pass: 1, fail: 1 };
      await world.tick();
      const red = world.lastClass(48452);
      if (red !== 'baseline-failing-focused' || world.merges.size) {
        return { ok: false, diff: 'Expected focused test refusal, got ' + red };
      }
      pr.head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      pr.receiptHead = pr.head;
      pr.focused = { pass: 2, fail: 0 };
      // Main can move between a green receipt and the merge attempt.
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(48452);
      if (conflict !== 'merge-conflict' || world.merges.size) {
        return { ok: false, diff: 'Expected merge-conflict refusal, got ' + conflict };
      }
      delete world.hooks.landResult;
      pr.head = 'cccccccccccccccccccccccccccccccccccccccc';
      await world.tick();
      if (world.lastClass(48452) !== 'stale-head' || world.merges.size) {
        return { ok: false, diff: 'Repaired head must reject the pre-conflict receipt' };
      }
      pr.receiptHead = pr.head;
      world.hooks.onPrNow = () => { pr.head = 'dddddddddddddddddddddddddddddddddddddddd'; };
      await world.tick();
      // A push after receipt selection must invalidate the in-flight landing too.
      const moved = world.lastClass(48452);
      if (moved !== 'head-moved' || world.merges.size) {
        return { ok: false, diff: 'Expected head-moved refusal, got ' + moved };
      }
      delete world.hooks.onPrNow;
      // A repaired branch can be visible before the parent has published its receipt.
      delete pr.receiptHead;
      await world.tick();
      const pending = world.lastClass(48452);
      if (pending !== 'no-receipt' || world.merges.size) {
        return { ok: false, diff: 'Expected no-receipt wait, got ' + pending };
      }
      pr.receiptHead = pr.head;
      pr.l0 = true;
      await world.tick();
      const skipped = world.lastClass(48452);
      if (skipped !== 'no-focused-stage' || world.merges.size) {
        return { ok: false, diff: 'Expected refusal for skipped focused tests, got ' + skipped };
      }
      delete pr.l0;
      await world.tick();
      const merges = world.merges.get(48452);
      ctx.recorder.event('host-pregate.landing', { stale, red, conflict, moved, pending, skipped, merges, violations: world.violations });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
