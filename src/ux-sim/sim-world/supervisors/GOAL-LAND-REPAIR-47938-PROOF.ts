// The two real gate-desk scenes exercise the merged runner; LandWorld runs the live land tick with simulated receipts.
import { tickLand } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as mailbox } from '../mail/gate-desk-tick-dies-after-mailbox.js';
import { simWorldScenarios as tickDoor } from '../ops/gate-desk-tick-dies-after-mailbox.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47938-PROOF',
  title: 'Gate desk survives interruption and landing requires a green receipt for the repaired head',
  async run(ctx) {
    // The mail scene kills a real tick after the mailbox ack and retries through the trigger registry.
    const interrupted = await mailbox[0]!.run(ctx);
    if (!interrupted.ok) return interrupted;
    // The original CLI entry still handles both the v3 desk report and v2 error report.
    const door = await tickDoor[0]!.run(ctx);
    if (!door.ok) return door;

    const head = '1cae44ceb24f8a9701a0123dcd1e8ebe41da10c9';
    const oldHead = '5b20b544842913003c6b940285057fa0d6b6e420';
    const redWorld = new LandWorld(ctx.seed);
    const world = new LandWorld(ctx.seed);
    try {
      redWorld.add({ number: 47938, head, files: ['src/loop-agent/v3/kind-runners.ts'] });
      const redDeps = redWorld.deps();
      const readReceipt = redDeps.receipt;
      redDeps.receipt = (pr, receiptHead) => {
        const receipt = readReceipt(pr, receiptHead);
        return receipt && { ...receipt, red: { failed: [{ name: 'diff-check', exit: 1 }] } };
      };
      const red = (await tickLand(redDeps)).decisions.find(d => d.pr === 47938);
      if (red?.cls !== 'pregate-red' || redWorld.merges.size !== 0) {
        return { ok: false, reason: 'Red receipt did not block landing', diff: JSON.stringify(red) };
      }

      const pr = world.add({ number: 47938, head, receiptHead: oldHead, files: ['src/loop-agent/v3/kind-runners.ts'] });
      await world.tick();
      const stale = world.lastClass(47938);
      if (stale !== 'stale-head' || world.merges.size !== 0) {
        return { ok: false, reason: 'Old receipt did not block landing', diff: JSON.stringify(world.ledger()) };
      }
      pr.receiptHead = head;
      await world.tick();
      const merges = world.merges.get(47938) ?? 0;
      ctx.recorder.event('land-repair.47938', { red: red.cls, stale, head, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally {
      redWorld.dispose();
      world.dispose();
    }
  },
}];
