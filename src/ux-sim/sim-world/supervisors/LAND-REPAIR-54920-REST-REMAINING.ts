import assert from 'node:assert/strict';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

/**
 * LAND-REPAIR-54920-REST-REMAINING: keep the existing landing decision while
 * making a fresh same-head receipt the only route out of no-receipt.
 *
 * The world supplies the real tickLand entry point and only fakes GitHub and
 * pregate facts.  A missing receipt, an old receipt, and a failed focused run
 * remain blocked; the repaired head lands once after its focused run is green.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-54920-REST-REMAINING',
  title: 'Preserve both landing behaviours and require a fresh same-head receipt',
  async run(ctx) {
    const world = new LandWorld(ctx.seed, {}, 1);
    try {
      const head = 'b'.repeat(40);
      const oldHead = 'a'.repeat(40);
      const pr = world.add({
        number: 54920,
        head,
        files: ['src/land-graph/land-graph.ts', 'src/land-graph/receipt.ts'],
        receiptHead: head,
        focused: { pass: 1, fail: 0 },
      });

      // The existing refusal behaviour is retained when no receipt exists.
      pr.receiptHead = undefined;
      await world.tick();
      assert.equal(world.lastClass(pr.number), 'no-receipt');
      assert.equal(world.merges.size, 0);

      // A receipt from the previous head is not evidence for this head.
      pr.receiptHead = oldHead;
      await world.tick();
      assert.equal(world.lastClass(pr.number), 'stale-head');
      assert.equal(world.merges.size, 0);

      // A same-head receipt with a failed focused run still cannot land.
      pr.receiptHead = head;
      pr.focused = { pass: 1, fail: 1 };
      await world.tick();
      assert.equal(world.lastClass(pr.number), 'baseline-failing-focused');
      assert.equal(world.merges.size, 0);

      // The repaired head is admitted only after the focused receipt is green.
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      assert.equal(world.merges.get(pr.number), 1);

      // Repeating the state cannot merge the PR a second time.
      await world.tick();
      assert.equal(world.merges.get(pr.number), 1);
      assert.deepEqual(world.violations, []);

      ctx.recorder.event('land-repair-54920', {
        noReceipt: 'no-receipt', stale: 'stale-head', focusedFailure: 'baseline-failing-focused',
        merged: world.merges.get(pr.number), repeatedMerge: world.merges.get(pr.number) === 1,
      });
      return { ok: true };
    } finally {
      world.dispose();
    }
  },
}];
