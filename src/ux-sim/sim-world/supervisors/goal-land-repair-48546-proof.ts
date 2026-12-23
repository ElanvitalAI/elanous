import { deepStrictEqual } from 'node:assert/strict';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as intake } from './goal-land-repair-46561-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48546-PROOF',
  title: 'Duplicate GREEN intake survives the merge and only the clean repaired head lands',
  engines: ['legacy'],
  async run(ctx) {
    const review = await intake[0]!.run(ctx);
    if (!review.ok) return review;

    for (const expected of ['no-receipt', 'stale-head', 'baseline-failing-focused', 'merge-conflict', 'landed']) {
      const world = new LandWorld(ctx.seed);
      try {
        const pr = world.add({ number: 48546, files: ['src/ux-sim/sim-world/supervisors/goal-land-repair-46561-proof.ts'] });
        if (expected === 'no-receipt') pr.receiptHead = undefined;
        if (expected === 'stale-head') pr.receiptHead = 'e0802010cba832091c61664112a5fdf5d06226c0';
        if (expected === 'baseline-failing-focused') pr.focused = { pass: 1, fail: 1 };
        if (expected === 'merge-conflict') world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });

        await world.tick();
        const merges = world.merges.get(48546) ?? 0;
        const outcome = world.lastClass(48546) ?? world.ledger().find(row =>
          row.pr === 48546 && row.head === pr.head && row.event === 'landed')?.event;
        ctx.recorder.event('land.receipt', { expected, outcome, merges });
        deepStrictEqual(outcome, expected);
        deepStrictEqual(merges, expected === 'landed' ? 1 : 0);
        deepStrictEqual(world.violations, []);
      } finally { world.dispose(); }
    }
    return { ok: true };
  },
}];
