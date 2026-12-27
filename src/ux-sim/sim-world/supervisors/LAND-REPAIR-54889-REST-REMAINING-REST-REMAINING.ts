import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as previous } from './LAND-REPAIR-54889-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-54889-REST-REMAINING-REST-REMAINING',
  title: 'Preserve the prior repair and require a green receipt for the new head',
  async run(ctx) {
    LandWorld.all = [];
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    // Synthetic receipts exercise the landing door; HQ must produce the real receipt.
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54889, files: ['src/ux-sim/sim-world/supervisors/GOAL-SPOT-READINESS-SWEEP-STARVED-PROOF.sim.test.ts'], receiptHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
      await world.tick();
      if (world.lastClass(54889) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Stale receipt accepted' };
      delete pr.receiptHead;
      await world.tick();
      if (world.lastClass(54889) !== 'no-receipt' || world.merges.size) return { ok: false, diff: 'Missing receipt accepted' };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(54889) !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: 'Failed focused test accepted' };
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      await world.tick();
      ctx.recorder.event('land-repair-54889-remaining', { merges: world.merges.get(54889), violations: world.violations });
      return world.merges.get(54889) === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
