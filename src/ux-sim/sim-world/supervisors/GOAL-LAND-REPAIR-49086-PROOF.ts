import { queueNoticeHead, withHeldMailContext, withPassiveResultContext, withQueueNoticeContext } from '../../../chat/interjection.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as autopilotProof } from './GOAL-SEAT-AUTOPILOT-DEFAULT-OFF-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49086-PROOF',
  title: 'Autopilot and held mail survive repair; landing requires a green receipt for the current head',
  async run(ctx) {
    const behavior = await autopilotProof[0]!.run(ctx);
    if (!behavior.ok) return behavior;
    const notice = withQueueNoticeContext('Check the goal', 'seat-mail', { senders: ['OP'] });
    const turn = withHeldMailContext(withPassiveResultContext(notice, ['Completed']), 'Held mail');
    const head = queueNoticeHead(turn);
    if (head?.source !== 'seat-mail' || head.body !== 'Check the goal' || head.senders?.join(',') !== 'OP') {
      return { ok: false, reason: 'Held mail obscured the original queue notice', diff: JSON.stringify(head) };
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 49086, files: ['src/chat/interjection.ts'], receiptHead: undefined });
      await world.tick();
      const missing = world.lastClass(pr.number);
      pr.receiptHead = 'a'.repeat(40);
      await world.tick();
      const stale = world.lastClass(pr.number);
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (missing !== 'no-receipt' || stale !== 'stale-head' || red !== 'baseline-failing-focused' || world.merges.size) {
        return { ok: false, reason: 'Missing, stale, or failing evidence failed to pin the PR', diff: JSON.stringify({ missing, stale, red, merges: world.merges.size }) };
      }
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.admission', { missing, stale, red, head: pr.head, merges, violations: world.violations });
      if (merges !== 1 || world.violations.length) return { ok: false, reason: 'Same-head green evidence did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }

    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      conflict.add({ number: 49086, files: ['src/chat/interjection.ts'] });
      await conflict.tick();
      const cls = conflict.lastClass(49086);
      ctx.recorder.event('land.repair.conflict', { cls, merges: conflict.merges.size });
      return cls === 'merge-conflict' && conflict.merges.size === 0
        ? { ok: true }
        : { ok: false, reason: 'Merge conflict did not pin the PR', diff: JSON.stringify(conflict.ledger()) };
    } finally { conflict.dispose(); }
  },
}];
