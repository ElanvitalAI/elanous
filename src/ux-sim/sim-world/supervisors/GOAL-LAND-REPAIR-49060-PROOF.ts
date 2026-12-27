// GOAL-LAND-REPAIR-49060-PROOF — PR #49060's repaired rail scene stays green and the
// landing tick admits only a green receipt for the repaired head.
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as railProof } from './GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const PR = 49060;
const OLD_HEAD = '2291cd4765580cc15eaa87cda2d3441083bdc334';
const REPAIRED_HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49060-PROOF',
  title: 'PR #49060 rail repair stays green and landing requires a same-head green receipt',
  async run(ctx) {
    const repaired = await railProof[0]!.run(ctx);
    if (!repaired.ok) return repaired;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: PR,
        head: REPAIRED_HEAD,
        receiptHead: undefined,
        files: [
          'scripts/ops/rail-catchup.py',
          'src/ux-sim/sim-world/supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF.ts',
          'src/ux-sim/sim-world/supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF.test.ts',
        ],
      });

      // E1: the sealed receipt from the old head is stale and a red current-head receipt is refused.
      await world.tick();
      const missing = world.lastClass(PR);
      pr.receiptHead = OLD_HEAD;
      await world.tick();
      const stale = world.lastClass(PR);
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(PR);
      if (missing !== 'no-receipt' || stale !== 'stale-head' || red !== 'baseline-failing-focused' || world.merges.size) {
        return simWorldFailure(JSON.stringify({ missing, stale, red, merges: world.merges.size }), 'missing, stale, or red evidence must refuse PR #49060');
      }

      // U1: once the repaired head has a green same-head receipt, one land tick lands it once.
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      const merges = world.merges.get(PR) ?? 0;
      if (merges !== 1 || world.violations.length) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'same-head green receipt must land PR #49060 exactly once');
      }
      ctx.recorder.event('land-repair-49060', { missing, stale, red, repairedHead: pr.head, merges, violations: world.violations });
    } finally {
      world.dispose();
    }

    // E1: a main merge conflict still refuses the repaired head. Keep this in a fresh world because
    // the real land loop sticks a conflict refusal to that head until a new repair head is pushed.
    const conflictWorld = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      const conflictPr = conflictWorld.add({ number: PR, head: REPAIRED_HEAD, receiptHead: REPAIRED_HEAD, focused: { pass: 1, fail: 0 } });
      await conflictWorld.tick();
      const conflict = conflictWorld.lastClass(conflictPr.number);
      ctx.recorder.event('land-repair-49060-conflict', { conflict, merges: conflictWorld.merges.size });
      return conflict === 'merge-conflict' && conflictWorld.merges.size === 0
        ? { ok: true }
        : simWorldFailure(JSON.stringify(conflictWorld.ledger()), 'main conflict must refuse PR #49060');
    } finally {
      conflictWorld.dispose();
    }
  },
}];
