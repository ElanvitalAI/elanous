// Simulated receipts exercise landing decisions; they do not establish a live pregate result.
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as reviewScenes } from './review-shows-neighbor-files.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58069-PROOF',
  title: 'PR #58069 ratchets and review routes pass; landing requires a current green receipt',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const ratchets = [
      ['test/rules-contract.test.ts', '헬퍼를 안 거친 기동 지점이 스냅샷과 정확히 같다'],
      ['scripts/ratchets/llm-catalog-literals.test.ts', 'no file carries more model-id lines than the frozen baseline'],
      ['src/instance/state-dir-provenance-ratchet.test.ts', 'ELANOUS_STATE_DIR 을 쓰는 파일은 ELANOUS_STATE_DIR_SOURCE 도 쓴다'],
    ];
    for (const [file, name] of ratchets) {
      const result = spawnSync(process.execPath, ['test', file!, '-t', name!], {
        cwd: repo, encoding: 'utf8', timeout: 90_000,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      if (result.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
        return { ok: false, diff: `Ratchet ${file} did not pass: ${result.error?.message ?? output.slice(-2000)}` };
      }
    }
    const review = reviewScenes.find(scene => scene.id === 'REVIEW-SHOWS-NEIGHBOR-FILES');
    if (!review) return { ok: false, diff: 'Review scenario missing' };
    const reviewResult = await review.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'review') });
    if (!reviewResult.ok) return reviewResult;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 58069, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40),
        files: ['src/ux-sim/sim-world/supervisors/review-shows-neighbor-files.ts'] });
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
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Old receipt accepted for new head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.58069', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
