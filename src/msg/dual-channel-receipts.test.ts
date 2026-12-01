import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DualChannelReceiptHub,
  loadDualChannelPolicy,
  type ChatChannelAdapter,
  type ChatChannelKind,
} from './dual-channel-receipts.js';

function makeMockAdapter(
  channel: ChatChannelKind,
  opts?: { failSend?: boolean; failReact?: boolean },
): {
  adapter: ChatChannelAdapter;
  sent: Array<{ threadKey: string; text: string; isFailover: boolean }>;
  reacted: Array<{ threadKey: string; stage: string; symbol: string }>;
} {
  const sent: Array<{ threadKey: string; text: string; isFailover: boolean }> = [];
  const reacted: Array<{ threadKey: string; stage: string; symbol: string }> = [];
  let msgSeq = 0;
  const adapter: ChatChannelAdapter = {
    channel,
    send: async (input) => {
      if (opts?.failSend) {
        return { ok: false, error: `${channel}-down` };
      }
      msgSeq += 1;
      sent.push({ threadKey: input.threadKey, text: input.text, isFailover: input.isFailover });
      return { ok: true, providerMessageId: `${channel}-msg-${msgSeq}` };
    },
    react: async (input) => {
      if (opts?.failReact) {
        return { ok: false, error: `${channel}-react-down` };
      }
      reacted.push({ threadKey: input.threadKey, stage: input.stage, symbol: input.symbol });
      return { ok: true };
    },
  };
  return { adapter, sent, reacted };
}

describe('CHAT-DUAL-CHANNEL-RECEIPTS', () => {
  test('loads policy YAML with 30s seen SLA, 5m answer SLA, and status reaction map', () => {
    const policy = loadDualChannelPolicy();
    expect(policy.cellId).toBe('CHAT-DUAL-CHANNEL-RECEIPTS');
    expect(policy.channels).toEqual(['telegram', 'discord']);
    expect(policy.delegateSeatOnTimeout).toBe('RES');
    expect(Object.keys(policy.reactions).sort()).toEqual([
      'processing',
      'received',
      'replied',
      'timeout_failover',
    ]);
  });

  test('fails over telegram -> discord with durable receipts and forward-only status reactions', async () => {
    let clock = 1_000_000;
    const tg = makeMockAdapter('telegram', { failSend: true });
    const dc = makeMockAdapter('discord');
    const dir = mkdtempSync(join(tmpdir(), 'dual-channel-receipts-'));
    const statePath = join(dir, 'threads.json');
    try {
      const hub = new DualChannelReceiptHub({
        adapters: { telegram: tg.adapter, discord: dc.adapter },
        statePath,
        now: () => clock,
      });

      const opened = hub.openInboundThread({
        channel: 'telegram',
        chatId: 'chat-ops',
        messageId: 'm-101',
        peerChatId: 'dc-ops',
        text: 'Check release gate status',
      });
      expect(opened.created).toBe(true);
      const dup = hub.openInboundThread({
        channel: 'telegram',
        chatId: 'chat-ops',
        messageId: 'm-101',
        text: 'Check release gate status',
      });
      expect(dup.created).toBe(false);
      expect(dup.thread.threadKey).toBe(opened.thread.threadKey);

      const tKey = opened.thread.threadKey;
      clock += 5_000;
      const r1 = await hub.markStatus(tKey, 'received');
      expect(r1.updated).toBe(true);
      const r2 = await hub.markStatus(tKey, 'processing');
      expect(r2.updated).toBe(true);
      // Backward transition is ignored (forward-only).
      const rBack = await hub.markStatus(tKey, 'received');
      expect(rBack.updated).toBe(false);

      const dispatch = await hub.sendThreadedMessage(tKey, 'Gate is green.', { markReplied: true });
      expect(dispatch.delivered).toBe(true);
      expect(dispatch.deliveredChannel).toBe('discord');
      expect(dispatch.failedOver).toBe(true);
      expect(dispatch.elsRedAlert).toBe(false);
      expect(dispatch.receipts.map((r) => `${r.channel}:${r.status}`)).toEqual([
        'telegram:failed',
        'discord:sent',
      ]);
      expect(dispatch.receipts[1]?.failedOverFrom).toBe('telegram');
      expect(dc.sent).toHaveLength(1);
      expect(dc.sent[0]?.isFailover).toBe(true);

      // Reload from disk verifies persistence of 1-message=1-thread binding & receipts.
      const reloaded = new DualChannelReceiptHub({
        adapters: { telegram: tg.adapter, discord: dc.adapter },
        statePath,
        now: () => clock,
      });
      const persisted = reloaded.getThread(tKey);
      expect(persisted?.status).toBe('replied');
      expect(persisted?.reactions.map((x) => x.stage)).toEqual([
        'received',
        'processing',
        'replied',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('triggers elsRedAlert when both telegram and discord fail delivery', async () => {
    const tg = makeMockAdapter('telegram', { failSend: true });
    const dc = makeMockAdapter('discord', { failSend: true });
    const alerts: string[] = [];
    const hub = new DualChannelReceiptHub({
      adapters: { telegram: tg.adapter, discord: dc.adapter },
      onBothChannelsFailed: (t) => alerts.push(t.threadKey),
    });
    const { thread } = hub.openInboundThread({
      channel: 'discord',
      chatId: 'dc-1',
      messageId: 'd-9',
      text: 'Alert test',
    });
    const out = await hub.sendThreadedMessage(thread.threadKey, 'Trying both channels');
    expect(out.delivered).toBe(false);
    expect(out.elsRedAlert).toBe(true);
    expect(out.receipts.map((r) => `${r.channel}:${r.status}`)).toEqual([
      'discord:failed',
      'telegram:failed',
    ]);
    expect(alerts).toEqual([thread.threadKey]);
  });

  test('sweeps 30s seen SLA and 5m unanswered SLA with RES delegate failover', async () => {
    const policy = loadDualChannelPolicy();
    let clock = 5_000_000;
    const tg = makeMockAdapter('telegram');
    const dc = makeMockAdapter('discord');
    const delegated: Array<{ threadKey: string; seat: string }> = [];

    const hub = new DualChannelReceiptHub({
      adapters: { telegram: tg.adapter, discord: dc.adapter },
      policy,
      now: () => clock,
      onDelegateTimeout: (thread, seat) => {
        delegated.push({ threadKey: thread.threadKey, seat });
      },
    });

    const { thread } = hub.openInboundThread({
      channel: 'telegram',
      chatId: 'tg-room',
      messageId: 'm-500',
      text: 'Status check?',
      atMs: clock,
    });

    clock += policy.seenSlaMs;
    const sweep1 = await hub.sweepSla(clock);
    expect(sweep1.seenBreachedThreads).toEqual([thread.threadKey]);
    expect(sweep1.answerFailoverThreads).toEqual([]);

    clock += policy.answerSlaMs;
    const sweep2 = await hub.sweepSla(clock);
    expect(sweep2.answerFailoverThreads).toEqual([thread.threadKey]);
    expect(delegated).toEqual([{ threadKey: thread.threadKey, seat: policy.delegateSeatOnTimeout }]);
    expect(hub.getThread(thread.threadKey)?.status).toBe('timeout_failover');
    expect(tg.sent).toHaveLength(1);
    expect(tg.sent[0]?.text).toContain(policy.delegateSeatOnTimeout);
  });
});
