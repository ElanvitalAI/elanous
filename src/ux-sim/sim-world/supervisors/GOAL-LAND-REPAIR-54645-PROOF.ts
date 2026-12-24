import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

// Receipt and merge outcomes are simulated; they are not a live pregate receipt.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54645-PROOF',
  title: 'The repaired focused test passes and the landing tick requires a same-head green',
  async run(ctx) {
    const test = spawnSync('bun', ['test', 'scripts/test-deterministic.test.ts', '-t',
      'runs an ignored outside absolute mock alone while keeping its ordinary neighbor'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
    });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    if (test.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return { ok: false, diff: `focused test exit ${test.status}: ${output.slice(-3000)}` };
    }
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54645, head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        receiptHead: '07cdadbe423cc223969013e23a0e924f1e813195', files: ['scripts/test-deterministic.test.ts'] });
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
      pr.head = 'cccccccccccccccccccccccccccccccccccccccc';
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'New head accepted old receipt' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.54645', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && !world.violations.length ? { ok: true }
        : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
