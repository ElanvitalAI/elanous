// Exercise the landing decision with simulated receipts; the real pregate must measure the actual PR head separately.
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 57806;
const RED_HEAD = '6ee4f9c24d78b4942f23a0c33e89aa1919533799';
const REPAIRED_HEAD = 'a'.repeat(40); // simulated replacement head, not a real pregate receipt

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57806-PROOF',
  title: 'Conflicts and red or stale receipts hold PR 57806; a same-head green receipt lands once',
  async run(ctx) {
    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    const red = new LandWorld(ctx.seed);
    const repaired = new LandWorld(ctx.seed, { noticeThrowsOnce: true });
    try {
      conflict.add({ number: PR, head: REPAIRED_HEAD });
      await conflict.tick();
      if (conflict.merges.size || conflict.lastClass(PR) !== 'merge-conflict') {
        return simWorldFailure(JSON.stringify(conflict.ledger()), 'a conflicting merged head must be refused');
      }

      red.add({ number: PR, head: RED_HEAD, focused: { pass: 1, fail: 1 } });
      await red.tick();
      if (red.merges.size || red.lastClass(PR) !== 'baseline-failing-focused') {
        return simWorldFailure(JSON.stringify(red.ledger()), 'a red same-head receipt must be refused');
      }

      const pr = repaired.add({ number: PR, head: REPAIRED_HEAD, receiptHead: RED_HEAD });
      await repaired.tick();
      if (repaired.merges.size || repaired.lastClass(PR) !== 'stale-head') {
        return simWorldFailure(JSON.stringify(repaired.ledger()), 'a receipt for the previous head must be refused');
      }
      pr.receiptHead = REPAIRED_HEAD;
      await repaired.tick(); // simulated interruption after merge, before notice
      await repaired.tick();
      await repaired.tick();
      const notices = repaired.posts.filter(p => p.body.includes('후통보')).length;
      if (repaired.merges.get(PR) !== 1 || notices !== 1 || repaired.violations.length) {
        return simWorldFailure(JSON.stringify({ ledger: repaired.ledger(), notices, violations: repaired.violations }), 'a green same-head receipt must land and notify exactly once');
      }
      ctx.recorder.event('land-repair-57806', { conflict: 'merge-conflict', red: 'baseline-failing-focused', stale: 'stale-head', merges: 1, notices });
      return { ok: true, summary: 'Simulated conflict, red and stale receipts hold; a same-head green receipt lands once' };
    } finally {
      conflict.dispose(); red.dispose(); repaired.dispose();
    }
  },
}];
