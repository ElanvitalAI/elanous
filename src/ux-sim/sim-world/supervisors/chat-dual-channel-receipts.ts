// SIM-WORLD supervisors · CHAT-DUAL-CHANNEL-RECEIPTS:
// Verifies Telegram<->Discord failover with delivery receipts, forward-only status reactions,
// both-channels-failed red alert, and 5m unanswered SLA delegation to RES.
import { join } from 'node:path';
import {
  DualChannelReceiptHub,
  loadDualChannelPolicy,
  type ChatChannelAdapter,
} from '../../../msg/dual-channel-receipts.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadDualChannelPolicy();
  let clock = 10_000_000 + ctx.seed * 1000;
  let tgSendDown = true;
  let dcSendDown = false;
  let dualAlerts = 0;
  const delegatedSeats: string[] = [];

  const mkAdapter = (channel: 'telegram' | 'discord'): ChatChannelAdapter => ({
    channel,
    send: async (input) => {
      if ((channel === 'telegram' && tgSendDown) || (channel === 'discord' && dcSendDown)) {
        return { ok: false, error: `${channel}-unavailable` };
      }
      return { ok: true, providerMessageId: `${channel}-${input.threadKey}` };
    },
    react: async () => ({ ok: true }),
  });

  const hub = new DualChannelReceiptHub({
    adapters: { telegram: mkAdapter('telegram'), discord: mkAdapter('discord') },
    policy,
    statePath: join(ctx.universeRoot, 'dual-channel.json'),
    now: () => clock,
    onBothChannelsFailed: () => {
      dualAlerts += 1;
    },
    onDelegateTimeout: (_t, seat) => {
      delegatedSeats.push(seat);
    },
  });

  // 1. Primary telegram down -> fails over to discord with receipts + full reaction lifecycle.
  const t1 = hub.openInboundThread({
    channel: 'telegram',
    chatId: 'room-1',
    messageId: `msg-a-${ctx.seed}`,
    text: 'Check deploy health',
    atMs: clock,
  }).thread;
  await hub.markStatus(t1.threadKey, 'received');
  await hub.markStatus(t1.threadKey, 'processing');
  const d1 = await hub.sendThreadedMessage(t1.threadKey, 'All green', { markReplied: true });

  // 2. Both channels down -> triggers elsRedAlert.
  dcSendDown = true;
  const t2 = hub.openInboundThread({
    channel: 'discord',
    chatId: 'room-2',
    messageId: `msg-b-${ctx.seed}`,
    text: 'Ping both down',
    atMs: clock,
  }).thread;
  const d2 = await hub.sendThreadedMessage(t2.threadKey, 'Cannot deliver');

  // 3. Channels recover -> t2 retry succeeds and closes; fresh t3 goes unanswered past 5m SLA -> RES delegate.
  tgSendDown = false;
  dcSendDown = false;
  await hub.sendThreadedMessage(t2.threadKey, 'Recovered delivery', { markReplied: true });
  const t3 = hub.openInboundThread({
    channel: 'telegram',
    chatId: 'room-1',
    messageId: `msg-c-${ctx.seed}`,
    text: 'Need urgent answer',
    atMs: clock,
  }).thread;
  clock += policy.answerSlaMs + 1;
  const sweep = await hub.sweepSla(clock);

  const obs = {
    failoverDelivered: d1.delivered,
    failoverChannel: d1.deliveredChannel,
    failoverReceipts: d1.receipts.map((r) => `${r.channel}:${r.status}`),
    t1Status: hub.getThread(t1.threadKey)?.status,
    dualFailRed: d2.elsRedAlert,
    dualAlerts,
    timeoutCount: sweep.answerFailoverThreads.length,
    delegatedSeats,
    t3Status: hub.getThread(t3.threadKey)?.status,
  };
  ctx.recorder.event('sup:chat-dual-channel-receipts', obs);

  const want = {
    failoverDelivered: true,
    failoverChannel: 'discord',
    failoverReceipts: ['telegram:failed', 'discord:sent'],
    t1Status: 'replied',
    dualFailRed: true,
    dualAlerts: 1,
    timeoutCount: 1,
    delegatedSeats: [policy.delegateSeatOnTimeout],
    t3Status: 'timeout_failover',
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'dual-channel-receipts-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-CHAT-DUAL-CHANNEL-RECEIPTS',
    title:
      'Telegram<->Discord dual-channel failover records per-channel receipts, advances status reactions, raises red alert on dual outage, and delegates to RES on 5m SLA breach',
    run: runScene,
  },
];
