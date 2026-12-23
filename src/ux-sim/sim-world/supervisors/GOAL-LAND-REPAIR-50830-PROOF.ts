import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50830-PROOF',
  title: '#50830 keeps npm-postinstall bakeable without src/ and lands once with a same-head green receipt',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const repoRoot = resolve(import.meta.dir, '../../../..');
    const stageDir = join(ctx.universeRoot, 'gate-deps-bake-stage', 'scripts');
    mkdirSync(stageDir, { recursive: true });
    const stagedScript = join(stageDir, 'npm-postinstall.cjs');
    try {
      copyFileSync(join(repoRoot, 'scripts/npm-postinstall.cjs'), stagedScript);
      const req = createRequire(stagedScript);
      const mod = req(stagedScript) as { shouldSkip?: () => boolean };
      if (typeof mod.shouldSkip !== 'function') {
        return { ok: false, reason: 'Staged npm-postinstall.cjs did not export shouldSkip', diff: typeof mod.shouldSkip };
      }
    } finally {
      rmSync(join(ctx.universeRoot, 'gate-deps-bake-stage'), { recursive: true, force: true });
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 50830,
        files: ['scripts/npm-postinstall.cjs', 'src/task-agent/card-evidence.ts'],
        receiptHead: undefined,
      });
      await world.tick();
      const refusal = world.lastClass(50830);
      if (refusal !== 'no-receipt' || world.merges.size) {
        return { ok: false, reason: 'Missing receipt did not block landing', diff: String(refusal) };
      }
      pr.receiptHead = '2701da3bc9fc19e3914a2e7df10e39c7068f46aa';
      await world.tick();
      const stale = world.lastClass(50830);
      if (stale !== 'stale-head' || world.merges.size) {
        return { ok: false, reason: 'Old receipt did not block landing', diff: String(stale) };
      }
      pr.receiptHead = pr.head;
      await world.tick();
      const merges = world.merges.get(50830);
      ctx.recorder.event('land-repair.50830', { refusal, stale, merges, violations: world.violations });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
