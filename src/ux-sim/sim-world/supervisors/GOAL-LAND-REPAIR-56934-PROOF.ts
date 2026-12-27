// The landing receipts below are simulated; a live same-head pregate remains separate evidence.
import { scanTsWaitLinesWithoutReason } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56934-PROOF',
  title: 'PR #56934 explains its ledger wait and lands only on a same-head green receipt',
  async run(ctx) {
    const file = 'scripts/release-loop/release-outside-update-check-node.ts';
    const source = ctx.readProduct(file);
    const reason = '// Give the current ledger writer time to release its lock before retrying.';
    const waitLine = source.split('\n').findIndex(line => line.includes('Bun.sleepSync(20)')) + 1;
    if (!source.includes(reason) || waitLine === 0 ||
        scanTsWaitLinesWithoutReason(source, file).some(row => row.line === waitLine) ||
        !scanTsWaitLinesWithoutReason(source.replace(reason, ''), file).some(row => row.line === waitLine)) {
      return { ok: false, diff: 'The release ledger wait is not guarded by its reason.' };
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 56934, head: 'a'.repeat(40), receiptHead: 'b'.repeat(40), files: [file] });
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
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Old receipt accepted for changed head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.56934', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
