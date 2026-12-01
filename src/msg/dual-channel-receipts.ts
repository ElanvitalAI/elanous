// CHAT-DUAL-CHANNEL-RECEIPTS (0.4.12 P1):
// Telegram <-> Discord dual-channel failover with per-channel delivery receipts,
// forward-only per-message status reaction lifecycle (received -> processing -> replied / timeout_failover),
// 30s seen SLA / 5m unanswered RES failover, and 1-message = 1-thread binding.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type ChatChannelKind = 'telegram' | 'discord';

export type ChatMessageStatus =
  | 'queued'
  | 'received'
  | 'processing'
  | 'replied'
  | 'timeout_failover';

export type ChatReactionStage = 'received' | 'processing' | 'replied' | 'timeout_failover';

export interface DualChannelPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly channels: readonly ChatChannelKind[];
  readonly seenSlaMs: number;
  readonly answerSlaMs: number;
  readonly maxAttemptsPerChannel: number;
  readonly delegateSeatOnTimeout: string;
  readonly reactions: Readonly<Record<ChatReactionStage, string>>;
  readonly requireThreadPerMessage: boolean;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/chat-dual-channel-receipts.yaml',
);

export function loadDualChannelPolicy(policyPath = DEFAULT_POLICY_PATH): DualChannelPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<DualChannelPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`dual-channel policy invalid at ${policyPath}`);
  }
  const seenSlaMs = raw.seenSlaMs;
  const answerSlaMs = raw.answerSlaMs;
  const maxAttemptsPerChannel = raw.maxAttemptsPerChannel;
  if (
    typeof seenSlaMs !== 'number' ||
    !Number.isFinite(seenSlaMs) ||
    seenSlaMs <= 0 ||
    typeof answerSlaMs !== 'number' ||
    !Number.isFinite(answerSlaMs) ||
    answerSlaMs <= 0 ||
    typeof maxAttemptsPerChannel !== 'number' ||
    !Number.isFinite(maxAttemptsPerChannel) ||
    maxAttemptsPerChannel < 1
  ) {
    throw new Error(`dual-channel policy numeric thresholds invalid at ${policyPath}`);
  }
  const reactions = raw.reactions;
  if (
    !reactions ||
    typeof reactions.received !== 'string' ||
    typeof reactions.processing !== 'string' ||
    typeof reactions.replied !== 'string' ||
    typeof reactions.timeout_failover !== 'string'
  ) {
    throw new Error(`dual-channel policy reactions table invalid at ${policyPath}`);
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'chat-dual-channel-receipts',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'CHAT-DUAL-CHANNEL-RECEIPTS',
    channels:
      Array.isArray(raw.channels) && raw.channels.length > 0
        ? (raw.channels as ChatChannelKind[])
        : ['telegram', 'discord'],
    seenSlaMs: Math.floor(seenSlaMs),
    answerSlaMs: Math.floor(answerSlaMs),
    maxAttemptsPerChannel: Math.floor(maxAttemptsPerChannel),
    delegateSeatOnTimeout:
      typeof raw.delegateSeatOnTimeout === 'string' && raw.delegateSeatOnTimeout.trim()
        ? raw.delegateSeatOnTimeout.trim()
        : 'RES',
    reactions: {
      received: reactions.received,
      processing: reactions.processing,
      replied: reactions.replied,
      timeout_failover: reactions.timeout_failover,
    },
    requireThreadPerMessage: raw.requireThreadPerMessage !== false,
  };
}

export function peerChannelOf(channel: ChatChannelKind): ChatChannelKind {
  return channel === 'telegram' ? 'discord' : 'telegram';
}

export interface ChannelSendInput {
  readonly channel: ChatChannelKind;
  readonly threadKey: string;
  readonly channelThreadId: string;
  readonly text: string;
  readonly replyToMessageId?: string;
  readonly isFailover: boolean;
  readonly failedOverFrom?: ChatChannelKind;
}

export interface ChannelSendResult {
  readonly ok: boolean;
  readonly providerMessageId?: string;
  readonly error?: string;
}

export interface ChannelReactInput {
  readonly channel: ChatChannelKind;
  readonly threadKey: string;
  readonly channelThreadId: string;
  readonly messageId: string;
  readonly stage: ChatReactionStage;
  readonly symbol: string;
}

export interface ChannelReactResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface ChatChannelAdapter {
  readonly channel: ChatChannelKind;
  readonly send: (input: ChannelSendInput) => Promise<ChannelSendResult>;
  readonly react: (input: ChannelReactInput) => Promise<ChannelReactResult>;
}

export interface ChannelDeliveryReceipt {
  readonly receiptId: string;
  readonly threadKey: string;
  readonly channel: ChatChannelKind;
  readonly kind: 'message' | 'reaction';
  readonly attempt: number;
  readonly status: 'sent' | 'failed';
  readonly atMs: number;
  readonly providerMessageId?: string;
  readonly failedOverFrom?: ChatChannelKind;
  readonly stage?: ChatReactionStage;
  readonly symbol?: string;
  readonly error?: string;
}

export interface ReactionLogEntry {
  readonly stage: ChatReactionStage;
  readonly symbol: string;
  readonly channel: ChatChannelKind;
  readonly atMs: number;
  readonly delivered: boolean;
}

export interface ChatThreadRecord {
  readonly threadKey: string;
  readonly originChannel: ChatChannelKind;
  readonly originMessageId: string;
  readonly topic: string;
  readonly channelThreadIds: Readonly<Record<ChatChannelKind, string>>;
  readonly status: ChatMessageStatus;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly seenAtMs?: number;
  readonly processingAtMs?: number;
  readonly repliedAtMs?: number;
  readonly seenSlaBreached: boolean;
  readonly answerSlaBreached: boolean;
  readonly delegatedToSeat?: string;
  readonly elsRedAlert: boolean;
  readonly reactions: readonly ReactionLogEntry[];
  readonly receipts: readonly ChannelDeliveryReceipt[];
}

export interface InboundChatMessage {
  readonly channel: ChatChannelKind;
  readonly chatId: string;
  readonly messageId: string;
  readonly peerChatId?: string;
  readonly topic?: string;
  readonly text: string;
  readonly atMs?: number;
}

export interface DispatchOutcome {
  readonly delivered: boolean;
  readonly deliveredChannel?: ChatChannelKind;
  readonly failedOver: boolean;
  readonly elsRedAlert: boolean;
  readonly receipts: readonly ChannelDeliveryReceipt[];
}

export interface SlaSweepOutcome {
  readonly seenBreachedThreads: readonly string[];
  readonly answerFailoverThreads: readonly string[];
  readonly delegateDispatches: readonly { readonly threadKey: string; readonly seat: string }[];
}

export interface DualChannelStoreSnapshot {
  readonly schema: number;
  readonly policyId: string;
  readonly threads: readonly ChatThreadRecord[];
}

export interface DualChannelHubOpts {
  readonly adapters: Readonly<Record<ChatChannelKind, ChatChannelAdapter>>;
  readonly policy?: DualChannelPolicy;
  readonly statePath?: string;
  readonly now?: () => number;
  readonly onDelegateTimeout?: (thread: ChatThreadRecord, delegateSeat: string) => void | Promise<void>;
  readonly onBothChannelsFailed?: (thread: ChatThreadRecord, receipts: readonly ChannelDeliveryReceipt[]) => void;
}

const STATUS_RANK: Readonly<Record<ChatMessageStatus, number>> = {
  queued: 0,
  received: 1,
  processing: 2,
  timeout_failover: 3,
  replied: 4,
};

function makeThreadKey(channel: ChatChannelKind, chatId: string, messageId: string): string {
  const digest = createHash('sha256')
    .update(`${channel}:${chatId}:${messageId}`)
    .digest('hex')
    .slice(0, 12);
  return `thr-${channel}-${digest}`;
}

function makeReceiptId(threadKey: string, seq: number, channel: ChatChannelKind): string {
  return `${threadKey}:rcpt:${seq}:${channel}`;
}

function atomicWriteJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
}

/**
 * Dual-channel Telegram <-> Discord hub managing 1-message=1-thread bindings,
 * automatic channel failover with delivery receipts, status reactions, and SLA escalation.
 */
export class DualChannelReceiptHub {
  private readonly policy: DualChannelPolicy;
  private readonly adapters: Readonly<Record<ChatChannelKind, ChatChannelAdapter>>;
  private readonly statePath?: string;
  private readonly now: () => number;
  private readonly onDelegateTimeout?: (
    thread: ChatThreadRecord,
    delegateSeat: string,
  ) => void | Promise<void>;
  private readonly onBothChannelsFailed?: (
    thread: ChatThreadRecord,
    receipts: readonly ChannelDeliveryReceipt[],
  ) => void;
  private readonly threads = new Map<string, ChatThreadRecord>();
  private receiptSeq = 0;

  constructor(opts: DualChannelHubOpts) {
    this.policy = opts.policy ?? loadDualChannelPolicy();
    this.adapters = opts.adapters;
    this.now = opts.now ?? (() => Date.now());
    if (opts.statePath !== undefined) this.statePath = opts.statePath;
    if (opts.onDelegateTimeout !== undefined) this.onDelegateTimeout = opts.onDelegateTimeout;
    if (opts.onBothChannelsFailed !== undefined) {
      this.onBothChannelsFailed = opts.onBothChannelsFailed;
    }
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.statePath || !existsSync(this.statePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as DualChannelStoreSnapshot;
      if (Array.isArray(parsed.threads)) {
        for (const t of parsed.threads) {
          this.threads.set(t.threadKey, t);
          this.receiptSeq += t.receipts.length;
        }
      }
    } catch {
      // Corrupt state file starts empty rather than crashing inbound channel handling.
    }
  }

  private persist(): void {
    if (!this.statePath) return;
    const snapshot: DualChannelStoreSnapshot = {
      schema: this.policy.schema,
      policyId: this.policy.policyId,
      threads: [...this.threads.values()],
    };
    atomicWriteJson(this.statePath, snapshot);
  }

  getThread(threadKey: string): ChatThreadRecord | undefined {
    return this.threads.get(threadKey);
  }

  listThreads(): readonly ChatThreadRecord[] {
    return [...this.threads.values()];
  }

  /**
   * Register an inbound message as its own dedicated 1-message=1-thread record.
   * Deduplicates idempotently by (channel, chatId, messageId).
   */
  openInboundThread(msg: InboundChatMessage): { readonly thread: ChatThreadRecord; readonly created: boolean } {
    const threadKey = makeThreadKey(msg.channel, msg.chatId, msg.messageId);
    const existing = this.threads.get(threadKey);
    if (existing) {
      return { thread: existing, created: false };
    }
    const atMs = msg.atMs ?? this.now();
    const channelThreadIds: Record<ChatChannelKind, string> = {
      telegram: msg.channel === 'telegram' ? `${msg.chatId}:${msg.messageId}` : `${msg.peerChatId ?? msg.chatId}:${threadKey}`,
      discord: msg.channel === 'discord' ? `${msg.chatId}:${msg.messageId}` : `${msg.peerChatId ?? msg.chatId}:${threadKey}`,
    };
    const topic = (msg.topic?.trim() || msg.text.trim().split(/\r?\n/, 1)[0] || threadKey).slice(0, 120);
    const record: ChatThreadRecord = {
      threadKey,
      originChannel: msg.channel,
      originMessageId: msg.messageId,
      topic,
      channelThreadIds,
      status: 'queued',
      createdAtMs: atMs,
      updatedAtMs: atMs,
      seenSlaBreached: false,
      answerSlaBreached: false,
      elsRedAlert: false,
      reactions: [],
      receipts: [],
    };
    this.threads.set(threadKey, record);
    this.persist();
    return { thread: record, created: true };
  }

  private async emitReactionWithFailover(
    thread: ChatThreadRecord,
    stage: ChatReactionStage,
  ): Promise<{
    readonly entry: ReactionLogEntry;
    readonly receipts: readonly ChannelDeliveryReceipt[];
    readonly elsRedAlert: boolean;
  }> {
    const symbol = this.policy.reactions[stage];
    const order: readonly ChatChannelKind[] = [
      thread.originChannel,
      peerChannelOf(thread.originChannel),
    ];
    const receipts: ChannelDeliveryReceipt[] = [];
    let deliveredChannel: ChatChannelKind | undefined;

    for (let idx = 0; idx < order.length; idx += 1) {
      const ch = order[idx]!;
      const adapter = this.adapters[ch];
      const failedOverFrom = idx > 0 ? order[0] : undefined;
      for (let attempt = 1; attempt <= this.policy.maxAttemptsPerChannel; attempt += 1) {
        this.receiptSeq += 1;
        const atMs = this.now();
        try {
          const res = await adapter.react({
            channel: ch,
            threadKey: thread.threadKey,
            channelThreadId: thread.channelThreadIds[ch],
            messageId: thread.originMessageId,
            stage,
            symbol,
          });
          const rcpt: ChannelDeliveryReceipt = {
            receiptId: makeReceiptId(thread.threadKey, this.receiptSeq, ch),
            threadKey: thread.threadKey,
            channel: ch,
            kind: 'reaction',
            attempt,
            status: res.ok ? 'sent' : 'failed',
            atMs,
            stage,
            symbol,
            ...(failedOverFrom !== undefined ? { failedOverFrom } : {}),
            ...(res.error !== undefined ? { error: res.error } : {}),
          };
          receipts.push(rcpt);
          if (res.ok) {
            deliveredChannel = ch;
            break;
          }
        } catch (err) {
          receipts.push({
            receiptId: makeReceiptId(thread.threadKey, this.receiptSeq, ch),
            threadKey: thread.threadKey,
            channel: ch,
            kind: 'reaction',
            attempt,
            status: 'failed',
            atMs,
            stage,
            symbol,
            ...(failedOverFrom !== undefined ? { failedOverFrom } : {}),
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (deliveredChannel !== undefined) break;
    }

    const entry: ReactionLogEntry = {
      stage,
      symbol,
      channel: deliveredChannel ?? thread.originChannel,
      atMs: this.now(),
      delivered: deliveredChannel !== undefined,
    };
    return { entry, receipts, elsRedAlert: deliveredChannel === undefined };
  }

  /**
   * Advance a thread's status reaction forward-only:
   * queued -> received (👀) -> processing (⚙️) -> replied (✅) / timeout_failover (⏰).
   */
  async markStatus(
    threadKey: string,
    stage: ChatReactionStage,
  ): Promise<{ readonly updated: boolean; readonly thread: ChatThreadRecord }> {
    const current = this.threads.get(threadKey);
    if (!current) {
      throw new Error(`dual-channel: unknown thread '${threadKey}'`);
    }
    if (STATUS_RANK[stage] <= STATUS_RANK[current.status]) {
      return { updated: false, thread: current };
    }
    const { entry, receipts, elsRedAlert } = await this.emitReactionWithFailover(current, stage);
    const nowMs = this.now();
    const next: ChatThreadRecord = {
      ...current,
      status: stage,
      updatedAtMs: nowMs,
      ...(stage === 'received' ? { seenAtMs: nowMs } : {}),
      ...(stage === 'processing' ? { processingAtMs: nowMs } : {}),
      ...(stage === 'replied' ? { repliedAtMs: nowMs } : {}),
      elsRedAlert: current.elsRedAlert || elsRedAlert,
      reactions: [...current.reactions, entry],
      receipts: [...current.receipts, ...receipts],
    };
    this.threads.set(threadKey, next);
    if (elsRedAlert) {
      this.onBothChannelsFailed?.(next, receipts);
    }
    this.persist();
    return { updated: true, thread: next };
  }

  /**
   * Send a threaded reply or notification with automatic Telegram <-> Discord failover
   * and durable per-channel delivery receipts.
   */
  async sendThreadedMessage(
    threadKey: string,
    text: string,
    opts?: { readonly preferredChannel?: ChatChannelKind; readonly markReplied?: boolean },
  ): Promise<DispatchOutcome> {
    const current = this.threads.get(threadKey);
    if (!current) {
      throw new Error(`dual-channel: unknown thread '${threadKey}'`);
    }
    const primary = opts?.preferredChannel ?? current.originChannel;
    const secondary = peerChannelOf(primary);
    const order: readonly ChatChannelKind[] = [primary, secondary];
    const receipts: ChannelDeliveryReceipt[] = [];
    let deliveredChannel: ChatChannelKind | undefined;

    for (let idx = 0; idx < order.length; idx += 1) {
      const ch = order[idx]!;
      const adapter = this.adapters[ch];
      const failedOverFrom = idx > 0 ? primary : undefined;
      for (let attempt = 1; attempt <= this.policy.maxAttemptsPerChannel; attempt += 1) {
        this.receiptSeq += 1;
        const atMs = this.now();
        try {
          const res = await adapter.send({
            channel: ch,
            threadKey: current.threadKey,
            channelThreadId: current.channelThreadIds[ch],
            text,
            ...(ch === current.originChannel ? { replyToMessageId: current.originMessageId } : {}),
            isFailover: idx > 0,
            ...(failedOverFrom !== undefined ? { failedOverFrom } : {}),
          });
          const rcpt: ChannelDeliveryReceipt = {
            receiptId: makeReceiptId(current.threadKey, this.receiptSeq, ch),
            threadKey: current.threadKey,
            channel: ch,
            kind: 'message',
            attempt,
            status: res.ok ? 'sent' : 'failed',
            atMs,
            ...(res.providerMessageId !== undefined
              ? { providerMessageId: res.providerMessageId }
              : {}),
            ...(failedOverFrom !== undefined ? { failedOverFrom } : {}),
            ...(res.error !== undefined ? { error: res.error } : {}),
          };
          receipts.push(rcpt);
          if (res.ok) {
            deliveredChannel = ch;
            break;
          }
        } catch (err) {
          receipts.push({
            receiptId: makeReceiptId(current.threadKey, this.receiptSeq, ch),
            threadKey: current.threadKey,
            channel: ch,
            kind: 'message',
            attempt,
            status: 'failed',
            atMs,
            ...(failedOverFrom !== undefined ? { failedOverFrom } : {}),
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (deliveredChannel !== undefined) break;
    }

    const elsRedAlert = deliveredChannel === undefined;
    const updatedRecord: ChatThreadRecord = {
      ...current,
      updatedAtMs: this.now(),
      elsRedAlert: current.elsRedAlert || elsRedAlert,
      receipts: [...current.receipts, ...receipts],
    };
    this.threads.set(threadKey, updatedRecord);
    if (elsRedAlert) {
      this.onBothChannelsFailed?.(updatedRecord, receipts);
    }
    this.persist();

    if (deliveredChannel !== undefined && opts?.markReplied) {
      await this.markStatus(threadKey, 'replied');
    }

    return {
      delivered: deliveredChannel !== undefined,
      ...(deliveredChannel !== undefined ? { deliveredChannel } : {}),
      failedOver: deliveredChannel !== undefined && deliveredChannel !== primary,
      elsRedAlert,
      receipts,
    };
  }

  /**
   * Sweep open threads against the 30s seen SLA and 5m unanswered SLA.
   * When unanswered past answerSlaMs, transitions to timeout_failover (⏰), sends a same-thread
   * failover alert (with dual-channel fallback), and invokes the RES delegate callback.
   */
  async sweepSla(nowMs = this.now()): Promise<SlaSweepOutcome> {
    const seenBreachedThreads: string[] = [];
    const answerFailoverThreads: string[] = [];
    const delegateDispatches: { readonly threadKey: string; readonly seat: string }[] = [];

    for (const thread of [...this.threads.values()]) {
      if (thread.status === 'replied') continue;
      const ageMs = nowMs - thread.createdAtMs;

      let working = thread;
      if (!working.seenAtMs && !working.seenSlaBreached && ageMs >= this.policy.seenSlaMs) {
        working = {
          ...working,
          seenSlaBreached: true,
          elsRedAlert: true,
          updatedAtMs: nowMs,
        };
        this.threads.set(working.threadKey, working);
        seenBreachedThreads.push(working.threadKey);
      }

      if (!working.answerSlaBreached && ageMs >= this.policy.answerSlaMs) {
        const seat = this.policy.delegateSeatOnTimeout;
        working = {
          ...working,
          answerSlaBreached: true,
          delegatedToSeat: seat,
          updatedAtMs: nowMs,
        };
        this.threads.set(working.threadKey, working);
        await this.markStatus(working.threadKey, 'timeout_failover');
        const alertText = `${this.policy.reactions.timeout_failover} unanswered SLA breached -> delegated to ${seat} (${working.threadKey})`;
        await this.sendThreadedMessage(working.threadKey, alertText);
        const latest = this.threads.get(working.threadKey) ?? working;
        await this.onDelegateTimeout?.(latest, seat);
        answerFailoverThreads.push(working.threadKey);
        delegateDispatches.push({ threadKey: working.threadKey, seat });
      }
    }

    this.persist();
    return {
      seenBreachedThreads,
      answerFailoverThreads,
      delegateDispatches,
    };
  }
}
