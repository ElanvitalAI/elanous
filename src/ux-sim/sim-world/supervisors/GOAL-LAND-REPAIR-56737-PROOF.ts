// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as coreFindingScenes } from './core-finding-53765-next-wake.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56737-PROOF',
  title: 'PR #56737 main-thread next-wake repair passes and lands only with a green same-head receipt',
  async run(ctx) {
    const coreProof = await coreFindingScenes[0]!.run({
      ...ctx,
      universeRoot: `${ctx.universeRoot}/core-finding-53765-next-wake`,
    });
    if (!coreProof.ok) return coreProof;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 56737,
        head: 'a'.repeat(40),
        receiptHead: 'b'.repeat(40),
        files: [
          'src/graph-runner/main-thread.ts',
          'src/graph-runner/main-thread.test.ts',
          'src/ux-sim/sim-world/supervisors/core-finding-53765-next-wake.ts',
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
      ctx.recorder.event('land.repair.56737', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
