import { LandWorld } from '../../land-graph-world.js';
import { proveDirections } from './GOAL-REVIEW-LOOP-ELAN-BODY-DOORS-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// The landing receipts below are simulated; they do not assert a live pregate result.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49508-PROOF',
  title: 'Review direction and landing admission after the repair',
  async run(ctx) {
    await proveDirections(ctx.universeRoot);
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 49508, head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        receiptHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        files: ['src/ux-sim/sim-world/judge/review-direction-auto-recommend.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (stale !== 'stale-head' || red !== 'baseline-failing-focused' || world.merges.size)
        return { ok: false, reason: 'Stale or red evidence did not pin the PR', diff: JSON.stringify({ stale, red }) };
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.49508', { stale, red, merges, violations: world.violations });
      if (merges !== 1 || world.violations.length)
        return { ok: false, reason: 'Same-head green did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
    const conflictWorld = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      conflictWorld.add({ number: 49508, files: ['src/ux-sim/sim-world/judge/review-direction-auto-recommend.ts'] });
      await conflictWorld.tick();
      const conflict = conflictWorld.lastClass(49508);
      ctx.recorder.event('land.repair.49508.conflict', { conflict, merges: conflictWorld.merges.size });
      return conflict === 'merge-conflict' && conflictWorld.merges.size === 0 ? { ok: true }
        : { ok: false, reason: 'Merge conflict did not pin the PR', diff: JSON.stringify(conflictWorld.ledger()) };
    } finally { conflictWorld.dispose(); }
  },
}];
