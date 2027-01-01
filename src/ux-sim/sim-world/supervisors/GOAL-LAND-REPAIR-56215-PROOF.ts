// Simulated receipts exercise landing decisions; they do not establish a live pregate result.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56215-PROOF',
  title: 'PR #56215 merges origin/main cleanly, passes interference ratchet, and lands on a same-head green receipt',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');

    // C1: Conflicted files retain both behaviours with zero conflict markers.
    const entrySrc = readFileSync(resolve(repo, 'src/tui/entry.ts'), 'utf8');
    const entryTest = readFileSync(resolve(repo, 'src/tui/entry.test.ts'), 'utf8');
    for (const [label, text] of [['src/tui/entry.ts', entrySrc], ['src/tui/entry.test.ts', entryTest]] as const) {
      if (/^(<{7}|={7}|>{7})/m.test(text)) {
        return { ok: false, diff: `Conflict markers remain in ${label}` };
      }
    }
    if (!entrySrc.includes('nowPending') || !entrySrc.includes('turnStallHandled')) {
      return { ok: false, diff: 'src/tui/entry.ts missing expected merged behaviours (nowPending / turnStallHandled)' };
    }
    if (!entryTest.includes('mockExecutionBadgeReads') || !entryTest.includes('17_000')) {
      return { ok: false, diff: 'src/tui/entry.test.ts missing expected merged behaviours (mockExecutionBadgeReads / 17_000)' };
    }

    // C1: The baseline-ratchets-red interference ratchet passes on the merged tree.
    const ratchet = spawnSync(
      process.execPath,
      ['test', 'scripts/ratchets/test-interference-patterns.test.ts', '-t', '저장소 전수'],
      { cwd: repo, encoding: 'utf8', timeout: 90_000 },
    );
    const ratchetOut = `${ratchet.stdout ?? ''}\n${ratchet.stderr ?? ''}`;
    if (ratchet.status !== 0 || !ratchetOut.includes('1 pass') || !ratchetOut.includes('0 fail')) {
      return { ok: false, diff: `Interference ratchet failed: ${ratchet.error?.message ?? ratchetOut.slice(-2000)}` };
    }

    // E1 & U1: LandWorld pins conflicts / red focused tests and lands only on a green same-head receipt.
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 56215,
        head: 'b'.repeat(40),
        receiptHead: 'a'.repeat(40),
        files: ['src/tui/entry.ts', 'src/tui/entry.test.ts'],
      });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, diff: `Expected stale-head pin, got ${stale}` };
      }

      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) {
        return { ok: false, diff: `Expected baseline-failing-focused pin, got ${red}` };
      }

      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) {
        return { ok: false, diff: `Expected merge-conflict pin, got ${conflict}` };
      }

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
      ctx.recorder.event('land.repair.56215', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true }
        : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
