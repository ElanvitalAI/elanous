// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as promiseKeptScenes } from '../mail/promise-kept-judge-sign-order-reason-code.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56882-PROOF',
  title: 'PR #56882 repair passes PROMISE-KEPT-JUDGE-SIGN-ORDER-REASON-CODE and lands only with a green same-head receipt',
  async run(ctx) {
    // C1: The repaired PR #56882 scenario runs and passes.
    const promiseKept = await promiseKeptScenes[0]!.run(ctx);
    if (!promiseKept.ok) return promiseKept;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 56882,
        head: 'a'.repeat(40),
        receiptHead: 'b'.repeat(40),
        files: [
          'src/msg/msg-store.ts',
          'src/ux-sim/sim-world/mail/GREEN-JUDGE-SIGN-ORDER-REASON-CODE.ts',
          'src/ux-sim/sim-world/mail/promise-kept-judge-sign-order-reason-code.ts',
          'src/ux-sim/worlds/expect/mail/promise-kept-judge-sign-order-reason-code.json',
          'src/ux-sim/worlds/packs/mail/promise-kept-judge-sign-order-reason-code.yaml',
        ],
      });

      // E1: Stale receipt head is refused before landing.
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale: ${stale}` };

      // E1: Red focused check on the current head is refused.
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red: ${red}` };

      // E1: Merge conflict on main is classified as merge-conflict and refused.
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `conflict: ${conflict}` };

      // E1: After advancing to a new repaired head, the old receipt is stale and refused.
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) {
        return { ok: false, diff: 'Old receipt accepted for new head' };
      }

      // U1: A land tick reads #56882's repaired head with a green same-head receipt and lands once.
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.56882', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
