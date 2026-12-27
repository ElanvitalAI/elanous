// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as autopsyQuotaAuthScenes } from './autopsy-quota-auth-classes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56608-PROOF',
  title: 'PR #56608 single-owner sim registration repair passes and lands only with a green receipt for the current head',
  async run(ctx) {
    const autopsyProof = await autopsyQuotaAuthScenes[0]!.run(ctx);
    if (!autopsyProof.ok) return autopsyProof;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 56608,
        head: 'a'.repeat(40),
        receiptHead: 'b'.repeat(40),
        files: [
          'graphs/policies/fleet-conductor.yaml',
          'src/kit/fleet-conductor/failed-goal-brain.ts',
          'src/kit/fleet-conductor/graph-nodes.test.ts',
          'src/kit/fleet-conductor/graph-nodes.ts',
          'src/kit/gate-desk/placement.ts',
          'src/ux-sim/sim-world/supervisors/autopsy-quota-auth-classes.ts',
          'src/ux-sim/worlds/expect/supervisors/autopsy-quota-auth-classes.json',
          'src/ux-sim/worlds/packs/supervisors/autopsy-quota-auth-classes.yaml',
        ],
      });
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
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) {
        return { ok: false, diff: 'Old receipt accepted for new head' };
      }
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.56608', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
