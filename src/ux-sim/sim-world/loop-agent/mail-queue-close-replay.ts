import { loadCard } from '../../../loop-agent/card.js';
import { emptyAgentState } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import type { MailQueueEnv } from '../../../loop-agent/v3/mail-queue-contract.js';
import { createMailQueueBody, readShippedPack, type MailQueueDeps, type QueueItem } from '../../../loop-agent/v3/mail-queue-kind.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAIN-CUT-MAIL-QUEUE-KIND-1',
  title: 'A queue using the leaf contract closes a receipt once across restart',
  async run({ universeRoot, recorder }) {
    const card = loadCard('steward-mail');
    const env: MailQueueEnv = { stateRoot: universeRoot, card: { id: card.id, address: card.address } };
    const pack = readShippedPack();
    const recipient = pack.recipients.find(seat => seat !== pack.actor);
    if (!recipient) throw new Error('The mail-queue policy has no managed recipient');
    const now = new Date('2026-12-06T12:00:00Z');
    const receipt: QueueItem = {
      id: 1, from: 'SIM-SENDER', to: recipient, at: now.toISOString(),
      kind: 'ack', intent: 'info', refs: [], body: 'Received the update.', reason: 'ack', hand: null,
    };
    const closeCalls: Array<{ recipient: string; ids: readonly number[]; by: string; rule: string }> = [];
    const unexpected = (): never => { throw new Error('The receipt must only use the queue close port'); };
    const deps: MailQueueDeps = {
      pack: () => pack,
      queue: seat => seat === recipient ? [receipt] : [],
      depth: seat => seat === recipient ? 1 : 0,
      jev: unexpected,
      stewardTick: async () => 'Synthetic steward tick',
      resolveHand: unexpected,
      escalateHand: unexpected,
      writerCheck: unexpected,
      blockAnswer: unexpected,
      reply: unexpected,
      post: unexpected,
      close: (seat, ids, by, rule) => {
        closeCalls.push({ recipient: seat, ids, by, rule });
        recorder.event('mail-queue.receipt.closed', { recipient: seat, ids, by, rule });
        return { closed: [...ids], refused: [] };
      },
      reopen: unexpected,
      pointer: unexpected,
      crownItems: () => [],
      sentCount: () => 0,
      recommend: unexpected,
      seen: unexpected,
      clock: () => now.getTime(),
    };
    const ctx: BodyCtx = { now, card, state: emptyAgentState(), recall: null, level: 'live' };

    return withPolicies(card.policies, async () => {
      recorder.event('mail-queue.receipt.arrived', { id: receipt.id, recipient });
      const body = createMailQueueBody(env, deps);
      const obs = await body.observe(ctx);
      const plan = body.plan(obs, ctx);
      const action = plan[0];
      if (plan.length !== 1 || action?.action !== 'close' || action.target !== recipient) {
        return { ok: false, diff: `Expected one close for ${recipient}, got ${JSON.stringify(plan)}` };
      }
      const result = await body.actions.close!.run(action.target, { ...ctx, obs, by: pack.actor });
      const expectedClose = { recipient, ids: [receipt.id], by: pack.actor, rule: 'close' };
      if (!result.ok || closeCalls.length !== 1 || JSON.stringify(closeCalls[0]) !== JSON.stringify(expectedClose)) {
        return { ok: false, diff: `Expected one handled receipt, got ${JSON.stringify({ result, closeCalls })}` };
      }

      // Replay the same input through a new body so only the persisted handled record can suppress it.
      const restarted = createMailQueueBody(env, deps);
      const replay = restarted.plan(await restarted.observe(ctx), ctx);
      recorder.event('mail-queue.receipt.replayed', { id: receipt.id, plannedActions: replay.length });
      return replay.length === 0
        ? { ok: true }
        : { ok: false, diff: `Expected no action on replay, got ${JSON.stringify(replay)}` };
    });
  },
}];
