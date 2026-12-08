// SIM-WORLD-OPS (CEO-TG-TO-ELS-OP-LIVE-1): the CEO telegram → ELS (els channel post) → OP seat channel
// round trip on the REAL createCeoChannel door, plus the inactive-channel failure receipt axes.
// Seeds:
//   CEO-TG-ELS-OP-1 — round trip: accepted CEO telegram message → waiting 1 → from=CEO to=OP 'coord' envelope
//     (the els channel post shape) → seen → accepted ingress → answered → ONE sendReply in the SAME
//     chat/messageId/thread → counts { waiting 0, answered 1, outbox 0 }. No throw anywhere.
//   CEO-TG-ELS-OP-2 — inactive channel axis 1: a reply the channel cannot send stays durable in the authorized
//     outbox (counts.outbox 1, audit 'answer-send-failed') — a receipt, not a throw — and retryOutbox delivers it
//     exactly once on the next success (audit 'outbox-retried', final counts 0/1/0).
//   CEO-TG-ELS-OP-3 — inactive channel axis 2: a whole-channel outage (sendReply false + a thrown ledger post)
//     still accepts and queues the message, keeps the failure durable (counts.outbox 1, 'answer-send-failed'), and
//     a rebooted channel answers exactly once after the egress recovers (final counts 0/1/0, nothing lost).
// Every seed runs the real createCeoChannel (real allowlist, real chat-bound dedupe key, real counts) on its own
// SQLite queue inside the scenario universe; the outside (egress, ledger post, SLA timers) is seamed. No token, no
// real seat ledger is ever opened. Ids are CEO-TG-ELS-OP-* (no collision with the OP-C* rows of this pack).
import { join } from 'node:path';
import { createCeoChannel, type CeoInbound } from '../../../els/ceo-channel.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

/** The SLA timers never fire inside a scenario (the stale/red axes live in the timer seams' own tests). */
const armNever = (): { cancel: () => void } => ({ cancel: () => {} });

const simGrant = { ingressId: 'a'.repeat(64), sessionId: 'sim-op-live', turnRunId: 'sim-turn-live' };
const KEY = { source: 'telegram', chatId: 'chat-op', messageId: 'm-1' } as const;
const CEO_MESSAGE: CeoInbound = { ...KEY, senderId: 'ceo-1', threadId: '777', text: 'P0 확인 요청', at: 999_000 };
const REPLY = '확인했습니다';

type ChannelEvents = Array<{ readonly event: string; readonly data: Record<string, unknown> }>;

interface Outside {
  readonly sendReply: (inbound: CeoInbound, text: string) => Promise<boolean>;
  readonly post: (envelope: unknown) => unknown;
}

const envelopeRecord = (envelope: unknown): { from: string | null; to: string | null; kind: string | null } => {
  const shape = (envelope ?? {}) as { from?: unknown; to?: unknown; kind?: unknown };
  return {
    from: typeof shape.from === 'string' ? shape.from : null,
    to: typeof shape.to === 'string' ? shape.to : null,
    kind: typeof shape.kind === 'string' ? shape.kind : null,
  };
};

const channelFor = (stateDir: string, outside: Outside, events: ChannelEvents) =>
  createCeoChannel({
    stateDir,
    allow: () => ['chat-op'],
    now: () => 1_000_000,
    arm: armNever,
    log: (event, data) => { events.push({ event, data }); },
    post: envelope => {
      events.push({ event: 'ledger-post', data: envelopeRecord(envelope) });
      return outside.post(envelope);
    },
    sendReply: async (inbound, text) => {
      events.push({ event: 'send-reply', data: { chatId: inbound.chatId, messageId: inbound.messageId, threadId: inbound.threadId ?? null, text } });
      return outside.sendReply(inbound, text);
    },
  });

/** Seed 1 — one allowed-chat CEO telegram message traverses the whole CEO→ELS→OP round trip. */
const roundTrip: SimWorldScenario = {
  id: 'CEO-TG-ELS-OP-1',
  title: 'one allowed chat CEO telegram message queues one row, posts from=CEO to=OP through the els channel, is seen, answered and replied in the same thread',
  async run(ctx) {
    const stateDir = join(ctx.universeRoot, 'ceo-tg-els-op-1');
    const events: ChannelEvents = [];
    const replies: Array<{ readonly inbound: CeoInbound; readonly text: string }> = [];
    const channel = channelFor(stateDir, {
      post: () => undefined,
      sendReply: async (inbound, text) => { replies.push({ inbound, text }); return true; },
    }, events);
    try {
      const received = await channel.receive(CEO_MESSAGE);
      const afterReceive = channel.counts();
      const seen = channel.markSeen(KEY);
      channel.acceptIngress(KEY, simGrant.ingressId, simGrant);
      const answered = await channel.markAnswered(KEY, REPLY, simGrant);
      const final = channel.counts();
      const post = events.find(entry => entry.event === 'ledger-post')?.data ?? null;
      const reply = replies[0];
      ctx.recorder.event('ceo-tg-els-op:round-trip', { received: received.status, post, seen, answered, final, replies: replies.length });
      if (received.status === 'accepted' && afterReceive.waiting === 1
        && post && post.from === 'CEO' && post.to === 'OP' && post.kind === 'coord'
        && seen && answered && replies.length === 1
        && reply && reply.inbound.chatId === 'chat-op' && reply.inbound.messageId === 'm-1'
        && reply.inbound.threadId === '777' && reply.text === REPLY
        && final.waiting === 0 && final.answered === 1 && final.outbox === 0) return { ok: true };
      return fail('CEO telegram message did not traverse receive→els channel post→seen→answered→reply',
        `receive ${received.status} · post ${JSON.stringify(post)} · seen ${seen} · answered ${answered} · replies ${JSON.stringify(replies.map(row => [row.inbound.chatId, row.inbound.messageId, row.inbound.threadId ?? null, row.text]))} · final ${JSON.stringify(final)}`);
    } finally { channel.stop(); }
  },
};

/** Seed 2 — inactive channel: the failed reply is a durable receipt and is retried exactly once on recovery. */
const inactiveChannelRetry: SimWorldScenario = {
  id: 'CEO-TG-ELS-OP-2',
  title: 'a reply the inactive channel cannot send stays durable in the authorized outbox (a receipt, not a throw) and is delivered exactly once on the next success',
  async run(ctx) {
    const stateDir = join(ctx.universeRoot, 'ceo-tg-els-op-2');
    const events: ChannelEvents = [];
    const sent: Array<{ readonly chatId: string; readonly messageId: string; readonly threadId: string | null; readonly text: string }> = [];
    let up = false;
    const channel = channelFor(stateDir, {
      post: () => undefined,
      sendReply: async (inbound, text) => {
        if (!up) return false;
        sent.push({ chatId: inbound.chatId, messageId: inbound.messageId, threadId: inbound.threadId ?? null, text });
        return true;
      },
    }, events);
    try {
      const received = await channel.receive(CEO_MESSAGE);
      channel.markSeen(KEY);
      channel.acceptIngress(KEY, simGrant.ingressId, simGrant);
      const answered = await channel.markAnswered(KEY, REPLY, simGrant);
      const whileDown = channel.counts();
      const sendFailed = events.some(entry => entry.event === 'answer-send-failed');
      up = true;
      const retried = await channel.retryOutbox();
      const retriedEvent = events.some(entry => entry.event === 'outbox-retried');
      const final = channel.counts();
      ctx.recorder.event('ceo-tg-els-op:inactive-retry', { received: received.status, answered, whileDown, sendFailed, retried, retriedEvent, final, sent: sent.length });
      if (received.status === 'accepted' && answered === false
        && whileDown.waiting === 0 && whileDown.answered === 0 && whileDown.outbox === 1
        && sendFailed && retriedEvent && retried === 1
        && sent.length === 1 && sent[0] && sent[0].chatId === 'chat-op' && sent[0].messageId === 'm-1'
        && sent[0].threadId === '777' && sent[0].text === REPLY
        && final.waiting === 0 && final.answered === 1 && final.outbox === 0) return { ok: true };
      return fail('the inactive channel did not keep the failure as a durable receipt retried exactly once',
        `receive ${received.status} · answered ${answered} · whileDown ${JSON.stringify(whileDown)} · sendFailed ${sendFailed} · retried ${retried} · retriedEvent ${retriedEvent} · sent ${JSON.stringify(sent)} · final ${JSON.stringify(final)}`);
    } finally { channel.stop(); }
  },
};

/** Seed 3 — whole-channel outage: the message survives, the failure stays a receipt, the reboot answers once. */
const channelOutageRecovery: SimWorldScenario = {
  id: 'CEO-TG-ELS-OP-3',
  title: 'a whole-channel outage keeps the message and the failure receipt durable, and a rebooted channel answers exactly once after the egress recovers',
  async run(ctx) {
    const stateDir = join(ctx.universeRoot, 'ceo-tg-els-op-3');
    const events: ChannelEvents = [];
    const sent: Array<{ readonly chatId: string; readonly messageId: string; readonly threadId: string | null; readonly text: string }> = [];
    let up = false;
    const outside: Outside = {
      post: () => { throw new Error('els channel down'); },
      sendReply: async (inbound, text) => {
        if (!up) return false;
        sent.push({ chatId: inbound.chatId, messageId: inbound.messageId, threadId: inbound.threadId ?? null, text });
        return true;
      },
    };
    const boot1 = channelFor(stateDir, outside, events);
    const received = await boot1.receive(CEO_MESSAGE);
    const whileDown = boot1.counts();
    boot1.markSeen(KEY);
    boot1.acceptIngress(KEY, simGrant.ingressId, simGrant);
    const answered = await boot1.markAnswered(KEY, REPLY, simGrant);
    const downCounts = boot1.counts();
    const sendFailed = events.some(entry => entry.event === 'answer-send-failed');
    const postEvent = events.find(entry => entry.event === 'ledger-post')?.data ?? null;
    boot1.stop();

    up = true;
    const boot2 = channelFor(stateDir, outside, events);
    const counts2 = boot2.counts();
    const retried = await boot2.retryOutbox();
    const final = boot2.counts();
    boot2.stop();
    ctx.recorder.event('ceo-tg-els-op:outage-recovery', { received: received.status, whileDown, answered, sendFailed, postEvent, counts2, retried, final, sent: sent.length });
    if (received.status !== 'accepted' || whileDown.waiting !== 1)
      return fail('the outage refused or lost the telegram message', `receive ${received.status} · whileDown ${JSON.stringify(whileDown)}`);
    if (answered !== false || !sendFailed || !postEvent || postEvent.from !== 'CEO' || postEvent.to !== 'OP' || postEvent.kind !== 'coord')
      return fail('the outage was not recorded as a CEO→OP receipt', `answered ${answered} · answer-send-failed ${sendFailed} · post ${JSON.stringify(postEvent)}`);
    if (downCounts.waiting !== 0 || downCounts.answered !== 0 || downCounts.outbox !== 1)
      return fail('the durable receipt state differs after the outage', `downCounts ${JSON.stringify(downCounts)}`);
    if (counts2.waiting !== 0 || counts2.answered !== 0 || counts2.outbox !== 1)
      return fail('the reboot lost the message or the receipt', `counts2 ${JSON.stringify(counts2)}`);
    if (retried !== 1 || sent.length !== 1 || !sent[0] || sent[0].chatId !== 'chat-op' || sent[0].messageId !== 'm-1'
      || sent[0].threadId !== '777' || sent[0].text !== REPLY
      || final.waiting !== 0 || final.answered !== 1 || final.outbox !== 0)
      return fail('the rebooted channel did not answer exactly once after recovery', `retried ${retried} · sent ${JSON.stringify(sent)} · final ${JSON.stringify(final)}`);
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [roundTrip, inactiveChannelRetry, channelOutageRecovery];
