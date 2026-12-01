import { originRef } from '../liaison/index.js';
import type { Message, MessageEnvelope, MsgStore } from '../../msg/msg-store.js';

export interface RelayedRecord {
  readonly sourceHost: string;
  readonly sourceId: number;
  readonly targetId: number;
  readonly originRef: string;
  readonly from: string;
  readonly to: string;
  readonly replyToTargetId?: number;
}

export interface MailRelayReceipt {
  readonly sourceHost: string;
  readonly targetHost: string;
  readonly relayed: number;
  readonly skippedLoop: number;
  readonly skippedDuplicate: number;
  readonly skippedCutoff: number;
  readonly failed: number;
  readonly cursors: Readonly<Record<string, number>>;
  readonly records: readonly RelayedRecord[];
  readonly errors: readonly string[];
}

export interface RemoteMailPort {
  list(seat: string, after: number, limit: number): readonly Message[];
  ack?(seat: string, id: number): void;
}

export interface TargetMailPort {
  post(envelope: MessageEnvelope): { readonly id: number };
  findByOrigin(sourceHost: string, sourceId: number): Message | null;
}

function normalizeHost(host: string): string {
  const clean = host.trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,31}$/u.test(clean)) {
    throw new Error(`invalid relay host identifier: ${host}`);
  }
  return clean;
}

/** Look up an already-relayed message in a MsgStore by its exact `origin:<host>:<id>` ref. */
export function findRelayedMessageByOrigin(store: MsgStore, sourceHost: string, sourceId: number): Message | null {
  const ref = originRef(normalizeHost(sourceHost), sourceId);
  const rows = store.db
    .query('SELECT id FROM msg_messages WHERE refs_json LIKE ? ORDER BY id ASC')
    .all(`%${JSON.stringify(ref)}%`) as Array<{ id: number }>;
  for (const row of rows) {
    const message = store.getMessage(row.id);
    if (message?.refs?.includes(ref)) return message;
  }
  return null;
}

/** Wrap a real MsgStore as a RemoteMailPort (used by test universes and in-process relays). */
export function msgStoreAsRemotePort(store: MsgStore): RemoteMailPort {
  return {
    list(seat, after, limit) {
      const start = Math.max(after, store.getCursor(seat));
      return store.list(seat, start, limit, { includeAcked: false });
    },
    ack(seat, id) {
      store.ack(seat, id);
    },
  };
}

/** Wrap a real MsgStore as a TargetMailPort with exact origin deduplication. */
export function msgStoreAsTargetPort(store: MsgStore): TargetMailPort {
  return {
    post(envelope) {
      return store.post(envelope, { dedupe: false });
    },
    findByOrigin(sourceHost, sourceId) {
      return findRelayedMessageByOrigin(store, sourceHost, sourceId);
    },
  };
}

/** True when a message already originated from `targetHost` (prevents ping-pong loops). */
export function isRelayLoopMessage(message: Message, targetHost: string): boolean {
  const normalizedTarget = normalizeHost(targetHost);
  const prefix = `origin:${normalizedTarget}:`;
  if (message.refs?.some(ref => ref.startsWith(prefix))) return true;
  if (message.body.startsWith(`[@${normalizedTarget} `) || message.body.startsWith(`[@${normalizedTarget}]`)) return true;
  return false;
}

/** Build the target envelope for a relayed message, tagging `origin:<sourceHost>:<id>` and preserving reply threads. */
export function buildRelayedEnvelope(
  sourceHost: string,
  message: Message,
  options: { readonly replyToTargetId?: number; readonly overrideTo?: string } = {},
): MessageEnvelope {
  const host = normalizeHost(sourceHost);
  const tag = originRef(host, message.id);
  const existingRefs = message.refs ?? [];
  const refs = existingRefs.includes(tag) ? [...existingRefs] : [...existingRefs, tag];
  const bodyPrefix = `[@${host} #${message.id}] `;
  const body = message.body.startsWith(`[@${host}`) ? message.body : `${bodyPrefix}${message.body}`;
  return {
    from: message.from,
    to: options.overrideTo ?? message.to,
    body,
    ...(message.kind !== undefined ? { kind: message.kind } : {}),
    ...(message.intent !== undefined ? { intent: message.intent } : {}),
    ...(message.priority !== undefined ? { priority: message.priority } : {}),
    ...(message.needsAck !== undefined ? { needsAck: message.needsAck } : {}),
    ...(message.correlationId !== undefined ? { correlationId: message.correlationId } : {}),
    ...(message.crownDirective !== undefined ? { crownDirective: message.crownDirective } : {}),
    ...(options.replyToTargetId !== undefined ? { replyTo: options.replyToTargetId } : {}),
    refs,
  };
}

export interface RelayBatchOptions {
  readonly sourceHost: string;
  readonly targetHost: string;
  readonly seats: readonly string[];
  readonly source: RemoteMailPort;
  readonly target: TargetMailPort;
  readonly cursors?: Readonly<Record<string, number>>;
  readonly cutoffIso?: string;
  readonly batchSize?: number;
  readonly ackOnSuccess?: boolean;
}

/**
 * Relay messages from `sourceHost` into `targetHost`, attaching `origin:<sourceHost>:<id>` on every relayed copy
 * so HQ opens `<host>:<id>` via `eln msg list --thread <host>:<id>` without SSH.
 * Absorbs `remote-mail-relay.sh` and `kingdom-mail-relay` into a pure, testable repo kit.
 */
export function relayMessagesBetweenStores(options: RelayBatchOptions): MailRelayReceipt {
  const sourceHost = normalizeHost(options.sourceHost);
  const targetHost = normalizeHost(options.targetHost);
  const batchSize = options.batchSize ?? 100;
  const ackOnSuccess = options.ackOnSuccess ?? true;
  const cursors: Record<string, number> = { ...(options.cursors ?? {}) };
  const records: RelayedRecord[] = [];
  const errors: string[] = [];
  let relayed = 0;
  let skippedLoop = 0;
  let skippedDuplicate = 0;
  let skippedCutoff = 0;
  let failed = 0;

  for (const seat of options.seats) {
    let cursor = cursors[seat] ?? 0;
    const messages = options.source.list(seat, cursor, batchSize);
    for (const message of messages) {
      if (options.cutoffIso !== undefined && message.createdAt < options.cutoffIso) {
        skippedCutoff += 1;
        if (ackOnSuccess) options.source.ack?.(seat, message.id);
        cursor = Math.max(cursor, message.id);
        continue;
      }
      if (isRelayLoopMessage(message, targetHost)) {
        skippedLoop += 1;
        if (ackOnSuccess) options.source.ack?.(seat, message.id);
        cursor = Math.max(cursor, message.id);
        continue;
      }
      const existing = options.target.findByOrigin(sourceHost, message.id);
      if (existing) {
        skippedDuplicate += 1;
        if (ackOnSuccess) options.source.ack?.(seat, message.id);
        cursor = Math.max(cursor, message.id);
        continue;
      }
      const replyParent = message.replyTo !== undefined
        ? options.target.findByOrigin(sourceHost, message.replyTo) : null;
      const envelope = buildRelayedEnvelope(sourceHost, message, {
        ...(replyParent ? { replyToTargetId: replyParent.id } : {}),
      });
      try {
        const posted = options.target.post(envelope);
        relayed += 1;
        records.push({
          sourceHost,
          sourceId: message.id,
          targetId: posted.id,
          originRef: originRef(sourceHost, message.id),
          from: envelope.from,
          to: envelope.to,
          ...(replyParent ? { replyToTargetId: replyParent.id } : {}),
        });
        if (ackOnSuccess) options.source.ack?.(seat, message.id);
        cursor = Math.max(cursor, message.id);
      } catch (error) {
        failed += 1;
        errors.push(`${sourceHost}#${message.id}: ${error instanceof Error ? error.message : String(error)}`);
        // Do not ack or advance cursor on post failure so the next tick retries cleanly.
        break;
      }
    }
    cursors[seat] = cursor;
  }

  return {
    sourceHost,
    targetHost,
    relayed,
    skippedLoop,
    skippedDuplicate,
    skippedCutoff,
    failed,
    cursors,
    records,
    errors,
  };
}

/** Convenience wrapper: relay remote host ledger messages into HQ (`origin:<remoteHost>:<id>`). */
export function relayRemoteStoreToHq(options: {
  readonly remoteHost: string;
  readonly hqHost?: string;
  readonly seats: readonly string[];
  readonly remoteStore: MsgStore;
  readonly hqStore: MsgStore;
  readonly cursors?: Readonly<Record<string, number>>;
  readonly cutoffIso?: string;
  readonly ackOnSuccess?: boolean;
}): MailRelayReceipt {
  return relayMessagesBetweenStores({
    sourceHost: options.remoteHost,
    targetHost: options.hqHost ?? 'hq',
    seats: options.seats,
    source: msgStoreAsRemotePort(options.remoteStore),
    target: msgStoreAsTargetPort(options.hqStore),
    ...(options.cursors ? { cursors: options.cursors } : {}),
    ...(options.cutoffIso ? { cutoffIso: options.cutoffIso } : {}),
    ...(options.ackOnSuccess !== undefined ? { ackOnSuccess: options.ackOnSuccess } : {}),
  });
}

export {
  auditDuplicatePostOffices,
  auditLegacyMailPollers,
  buildMailRelayEventPredicate,
  computeP95LatencyMs,
  startSseMailRelay,
  type DuplicatePostOfficeAudit,
  type LegacyMailPollerAudit,
  type LegacyMailPollerRow,
  type PostOfficeProcessRow,
  type SseMailRelayHandle,
  type SseMailRelayOptions,
  type SseMailRelayStats,
} from './sse-relay.js';
