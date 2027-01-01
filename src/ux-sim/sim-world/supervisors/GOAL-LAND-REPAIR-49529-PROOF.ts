import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as mailScenarios } from '../ops/fu-main-516e5aac02073c4c26c8.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 49529;
const OLD_HEAD = 'fe2a1240d339517f7d282155ba60b1efce923608';
// A simulation identity, not a claim that a future PR head already has a receipt.
const REPAIRED_HEAD = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49529-PROOF',
  title: 'PR #49529 mail recovery and same-head landing admission',
  async run(ctx) {
    const mail = mailScenarios.find(scene => scene.id === 'FU-MAIN-516E5AAC02073C4C26C8');
    if (!mail) return simWorldFailure('missing mail scenario', 'the original PR proof must exist');
    const mailResult = await mail.run(ctx);
    if (!mailResult.ok) return mailResult;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: PR, head: REPAIRED_HEAD, receiptHead: undefined,
        files: ['src/skills/tools/ops-ledger.test.ts', 'src/ux-sim/sim-world/ops/fu-main-516e5aac02073c4c26c8.ts'] });
      await world.tick();
      const missing = world.lastClass(PR);
      pr.receiptHead = OLD_HEAD;
      await world.tick();
      const stale = world.lastClass(PR);
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(PR);
      if (missing !== 'no-receipt' || stale !== 'stale-head' || red !== 'baseline-failing-focused' || world.merges.size !== 0) {
        return simWorldFailure(JSON.stringify({ missing, stale, red, ledger: world.ledger() }), 'missing, stale, and failing receipts must not land');
      }
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      await world.tick();
      if (world.merges.get(PR) !== 1 || world.violations.length !== 0) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'a same-head green receipt must land exactly once');
      }
      ctx.recorder.event('land-repair-49529', { missing, stale, red, head: pr.head, merges: world.merges.get(PR) });
    } finally {
      world.dispose();
    }

    const conflictWorld = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      conflictWorld.add({ number: PR, head: REPAIRED_HEAD, receiptHead: REPAIRED_HEAD, focused: { pass: 1, fail: 0 } });
      await conflictWorld.tick();
      const conflict = conflictWorld.lastClass(PR);
      if (conflict !== 'merge-conflict' || conflictWorld.merges.size !== 0) {
        return simWorldFailure(JSON.stringify(conflictWorld.ledger()), 'a main merge conflict must refuse landing');
      }
      ctx.recorder.event('land-repair-49529-conflict', { conflict });
      return { ok: true };
    } finally {
      conflictWorld.dispose();
    }
  },
}];
