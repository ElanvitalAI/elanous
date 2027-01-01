import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { dispatchMsgPost } from '../../../skills/tools/ops-ledger.js';
import { armMessageFollowUp } from '../../../msg/msg-follow-up.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { evaluateWaker, listWakers, type SelfTimerDeps } from '../../../msg/self-timer-watch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-40038E28FDD5D2579862-REST-OPEN',
  title: 'A request keeps its reply watcher and wakes its sender',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, `msg-follow-up-${ctx.seed}`);
      let clock = Date.parse('2026-11-24T00:00:00Z');
      let launches = 0;
      const notices: string[] = [];
      const now = () => new Date(clock);
      const ledger = new CommitmentLedger({ root: join(root, 'ledger'), now });
      const timer: SelfTimerDeps = { root: join(root, 'wakers'), ledger, now,
        probes: { mailReplied: async () => false, prMerged: async () => false, reviewArrived: async () => false, fileExists: async () => false },
        postNotice: async (seat, body) => { notices.push(`${seat}:${body}`); return 1; } };
      const deps = { openStore: () => new MsgStore(join(root, 'messages.db')),
        followUp: (message: Parameters<typeof armMessageFollowUp>[0], pr: number | undefined) => armMessageFollowUp(message, pr, { ledger, timer, launch: async () => { launches++; } }) };
      const args = { from: 'TC', to: 'CX-5', body: 'Please investigate', intent: 'request' };
      const first = await dispatchMsgPost(args, deps);
      assert.equal(first.ok, true);
      assert.ok(first.message);
      assert.ok(first.followUp && !('error' in first.followUp));
      assert.equal(first.followUp.condition, `mail-reply:${first.message.id}`);
      assert.equal(first.followUp.merged, false);
      const again = await deps.followUp(first.message, undefined);
      assert.equal(again.merged, true);
      assert.equal(again.wakerId, first.followUp.wakerId);
      assert.equal(launches, 1);
      const wakers = listWakers('TC', timer);
      assert.equal(wakers.length, 1);
      const waker = wakers[0]!;
      assert.equal(Date.parse(waker.deadlineAt) - Date.parse(waker.armedAt), 1_800_000);
      clock += 1_800_000;
      assert.equal((await evaluateWaker('TC', waker.id, timer)).outcome, 'expired');
      assert.equal(notices.length, 1);
      assert.ok(notices[0]!.includes('TC:'));
      assert.ok(notices[0]!.includes(`mail-reply:${first.message.id}`));
      // A separate request is deliberately protected from mail deduplication.
      const second = await dispatchMsgPost(args, deps);
      assert.ok(second.message);
      assert.notEqual(second.message.id, first.message.id);
      assert.ok(second.followUp && !('error' in second.followUp));
      assert.equal(second.followUp.condition, `mail-reply:${second.message.id}`);
      assert.equal(second.followUp.merged, false);
      assert.equal(launches, 2);
      let attempts = 0;
      const retryDeps = { ...deps, followUp: (message: Parameters<typeof armMessageFollowUp>[0], pr: number | undefined) => armMessageFollowUp(message, pr, { ledger, timer, launch: async () => { if (++attempts === 1) throw new Error('launch failed'); } }) };
      const retryArgs = { ...args, body: 'Please investigate the retry' };
      const failed = await dispatchMsgPost(retryArgs, retryDeps);
      assert.deepEqual(failed.followUp, { error: 'launch failed' });
      assert.ok(failed.message);
      const retried = await dispatchMsgPost(retryArgs, retryDeps);
      assert.ok(retried.message);
      assert.notEqual(retried.message.id, failed.message.id);
      assert.ok(retried.followUp && !('error' in retried.followUp));
      assert.equal(retried.followUp.condition, `mail-reply:${retried.message.id}`);
      assert.equal(attempts, 2);
      assert.ok(listWakers('TC', timer).some(item => item.condition === `mail-reply:${failed.message!.id}`));
      ctx.recorder.event('request-follow-up', { watchers: 2, firstExpired: true, launches: 2 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
