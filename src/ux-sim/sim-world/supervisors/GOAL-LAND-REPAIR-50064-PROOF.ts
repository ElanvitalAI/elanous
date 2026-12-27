// Synthetic receipts exercise the land graph; they are not live pregate evidence.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { moduleRelativePolicies } from '../../../../scripts/ratchets/module-relative-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { exerciseOfficeRollout } from './GOAL-OFFICE-ELANOUS-ROLLOUT-PROOF.js';
import { simWorldScenarios as edgeScenes } from '../desktop/GOAL-OFFICE-ROLLOUT-SIM-EDGE-PACK-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50064-PROOF',
  title: 'Rollout repair preserves shipped behavior and holds red, conflicting or stale landing receipts',
  async run(ctx) {
    const source = readFileSync(resolve(import.meta.dir, '../../../platform/office-rollout.ts'), 'utf8');
    const offenders = moduleRelativePolicies(source);
    if (offenders.length) return simWorldFailure(JSON.stringify(offenders), 'module-relative policy path returned');
    await exerciseOfficeRollout('shipped-ports');
    await exerciseOfficeRollout('rerun-preserves-receipt');
    const edge = edgeScenes.find(scene => scene.id === 'OFFICE-ROLLOUT-EDGE-ANTIVIRUS');
    if (!edge) return simWorldFailure('antivirus edge missing');
    const edgeResult = await edge.run(ctx);
    if (!edgeResult.ok) return edgeResult;

    const world = new LandWorld(ctx.seed, { noticeThrowsOnce: true });
    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      const oldHead = 'a'.repeat(40), repairedHead = 'b'.repeat(40);
      const pr = world.add({ number: 50064, head: repairedHead, receiptHead: oldHead,
        files: ['src/platform/office-rollout.ts'] });
      await world.tick();
      if (world.lastClass(50064) !== 'stale-head' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'stale receipt must be held');
      pr.receiptHead = repairedHead;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(50064) !== 'baseline-failing-focused' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'red receipt must be held');
      conflict.add({ number: 50064, head: repairedHead });
      await conflict.tick();
      if (conflict.lastClass(50064) !== 'merge-conflict' || conflict.merges.size) return simWorldFailure(JSON.stringify(conflict.ledger()), 'merge conflict must be held');
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      await world.tick();
      await world.tick();
      const notices = world.posts.filter(post => post.body.includes('후통보')).length;
      if (world.merges.get(50064) !== 1 || notices !== 1 || world.violations.length) {
        return simWorldFailure(JSON.stringify({ ledger: world.ledger(), notices, violations: world.violations }), 'same-head green must land once and recover its notice');
      }
      ctx.recorder.event('land.repair.50064', { stale: true, red: true, conflict: true, merges: 1, notices });
      return { ok: true };
    } finally { world.dispose(); conflict.dispose(); }
  },
}];
