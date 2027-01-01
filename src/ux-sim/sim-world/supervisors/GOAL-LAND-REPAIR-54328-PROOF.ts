import { LandWorld } from '../../land-graph-world.js';
import { checkHostShareRows } from '../guardian/lane-host-share-row-checks.js';
import type { SimWorldScenario } from '../types.js';

// This scene uses simulated receipts; a live same-head pregate must still be measured separately.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54328-PROOF',
  title: 'Placement works and landing requires a green receipt for the current head',
  async run(ctx) {
    const placement = checkHostShareRows(ctx);
    if (!placement.ok) return placement;
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54328, head: 'd66530f97ce8097f4b4f3d8d5577273593048901',
        receiptHead: '9d082ee6b4353100de06d0d32050127b8e2ab86d', files: ['src/kit/gate-desk/index.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale receipt: ${stale}` };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red receipt: ${red}` };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `conflict: ${conflict}` };
      delete world.hooks.landResult;
      pr.head = 'b'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'repaired head accepted an old receipt' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.54328', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
