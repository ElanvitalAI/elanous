// The landing receipts below are synthetic, not a live pregate result.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49789-PROOF',
  title: 'Credential recipe and launcher repair with same-head landing',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const checks = [
      { args: ['test', 'src/ux-sim/sim-world/supervisors/GOAL-CRED-RECIPES-GH-PROOF.test.ts'], passed: '5 pass' },
      { args: ['test', 'test/rules-contract.test.ts', '-t', '헬퍼를 안 거친 기동 지점이 스냅샷과 정확히 같다'], passed: '1 pass' },
    ];
    for (const check of checks) {
      const result = spawnSync(process.execPath, check.args, { cwd: repo, encoding: 'utf8', timeout: 90_000 });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      if (result.status !== 0 || !output.includes(check.passed) || !output.includes('0 fail')) {
        return { ok: false, diff: `Focused check failed: ${check.args[1]}: ${result.error?.message ?? output.slice(-2000)}` };
      }
    }
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 49789, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40),
        files: ['src/ux-sim/sim-world/supervisors/GOAL-CRED-RECIPES-GH-PROOF.test.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale receipt: ${stale}` };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `focused failure: ${red}` };
      pr.focused = { pass: 5, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `merge conflict: ${conflict}` };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Old receipt accepted for repaired head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.49789', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
