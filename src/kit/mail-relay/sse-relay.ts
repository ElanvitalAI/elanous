// MAIL-RELAY-ON-SSE (0.4.6 P1 · SCHEDULE-TIME-MAP.md §②-3 #33 · §⑤):
// Replaces 9 legacy 1-minute mail pollers with ONE post-office SSE event subscriber (`GET /events`)
// wired to `event(msg.posted)` / `mail-from` trigger predicates, plus pure audits for sub-minute/rc=1
// pollers and duplicate secondary post offices (e.g. a retired host still running a second post office).
// Zero new setInterval calls (uses abortable sleep like msg-sse-client.ts); zero hardcoded hostnames/paths.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { debug } from '../../debug/log.js';
import type { Predicate } from '../../loops/trigger-conditions.js';
import { appendTriggerEvent, TRIGGER_EVENT_LEDGER } from '../../loops/trigger-events.js';
import { canonicalSeatId, type Message } from '../../msg/msg-store.js';
import { originRef } from '../liaison/index.js';
import {
  buildRelayedEnvelope,
  isRelayLoopMessage,
  type RelayedRecord,
  type RemoteMailPort,
  type TargetMailPort,
} from './index.js';

export interface SseMailRelayOptions {
  readonly sourceHost: string;
  readonly targetHost: string;
  /** Source post office base URL (serves `GET /events`). Absent = fallback ledger drain only. */
  readonly url?: string;
  readonly token?: () => string;
  /** Optional recipient/sender filters passed to `GET /events?to=...&from=...`. */
  readonly toSeats?: readonly string[];
  readonly fromSeats?: readonly string[];
  /** Target mail port (HQ store or remote adapter). */
  readonly target: TargetMailPort;
  /** Optional fallback ledger reader used while SSE is unavailable and for optional ack on relay. */
  readonly sourceFallback?: RemoteMailPort;
  /** Optional atomic cursor persistence file (`{ sourceHost, targetHost, cursor }`). */
  readonly cursorPath?: string;
  /** Optional initial cursor override when no cursor file exists yet. */
  readonly initialCursor?: number;
  /** Optional target `{stateRoot}/loops/trigger-events.jsonl` to emit `msg.posted` upon relay. */
  readonly targetTriggerEventLedger?: string;
  readonly ackOnSuccess?: boolean;
  readonly onRelayed?: (record: RelayedRecord & { readonly latencyMs: number }) => void;
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly backoff?: { readonly initialMs?: number; readonly maxMs?: number };
  readonly fallbackPollMs?: number;
  readonly idleTimeoutMs?: number;
  readonly nowMs?: () => number;
}

export interface SseMailRelayStats {
  readonly sourceHost: string;
  readonly targetHost: string;
  readonly cursor: number;
  readonly mode: 'sse' | 'fallback-poll';
  readonly connected: boolean;
  readonly relayed: number;
  readonly skippedLoop: number;
  readonly skippedDuplicate: number;
  readonly failed: number;
  readonly reconnects: number;
  readonly latenciesMs: readonly number[];
  readonly p95LatencyMs: number | null;
  readonly records: readonly RelayedRecord[];
  readonly errors: readonly string[];
}

export interface SseMailRelayHandle {
  stats(): SseMailRelayStats;
  stop(): Promise<void>;
}

const logTag = 'mail-relay.sse';

function cleanHost(host: string): string {
  const clean = host.trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,31}$/u.test(clean)) {
    throw new Error(`invalid relay host identifier: ${host}`);
  }
  return clean;
}

function readRelayCursor(path: string | undefined, sourceHost: string, targetHost: string): number | undefined {
  if (!path) return undefined;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { sourceHost?: unknown; targetHost?: unknown; cursor?: unknown };
    if (raw.sourceHost !== sourceHost || raw.targetHost !== targetHost) return undefined;
    return typeof raw.cursor === 'number' && Number.isSafeInteger(raw.cursor) && raw.cursor >= 0 ? raw.cursor : undefined;
  } catch {
    return undefined;
  }
}

function writeRelayCursor(path: string | undefined, sourceHost: string, targetHost: string, cursor: number): void {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify({ sourceHost, targetHost, cursor, at: new Date().toISOString() }));
  renameSync(tmp, path);
}

/** Pure p95 latency helper over non-empty latency samples (returns null when empty). */
export function computeP95LatencyMs(samples: readonly number[]): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[idx]!;
}

/**
 * Pure: build the canonical trigger predicate for SSE mail arrival (`event(msg.posted)` and optional `mail-from`).
 * Plugs directly into `parsePredicate` and `triggersForEvent` (`src/loops/trigger-registry.ts`).
 */
export function buildMailRelayEventPredicate(options: {
  readonly ledger?: string;
  readonly from?: string;
  readonly to?: string;
  readonly includeMailFromWatch?: boolean;
} = {}): Predicate {
  const match: Record<string, string | number | boolean> = { topic: 'msg.posted' };
  const from = options.from ? canonicalSeatId(options.from) : undefined;
  const to = options.to ? canonicalSeatId(options.to) : undefined;
  if (from) match.from = from;
  if (to) match.to = to;
  const eventPred: Predicate = { kind: 'event', ledger: options.ledger ?? TRIGGER_EVENT_LEDGER, match };
  if (options.includeMailFromWatch && from) {
    return { kind: 'any', of: [eventPred, { kind: 'watch', watch: `mail-from:${from}` }] };
  }
  return eventPred;
}

export interface LegacyMailPollerRow {
  readonly id: string;
  readonly intervalSec: number | null;
  readonly lastRc: number;
  readonly active: boolean;
}

export interface LegacyMailPollerAudit {
  readonly ok: boolean;
  readonly subMinutePollers: readonly string[];
  readonly failingPollers: readonly string[];
}

/** Pure audit for SCHEDULE-TIME-MAP §⑤: 0 active pollers with interval ≤ 60s and 0 active failing (rc != 0) pollers. */
export function auditLegacyMailPollers(jobs: readonly LegacyMailPollerRow[]): LegacyMailPollerAudit {
  const subMinutePollers: string[] = [];
  const failingPollers: string[] = [];
  for (const job of jobs) {
    if (!job.active) continue;
    if (job.intervalSec !== null && Number.isFinite(job.intervalSec) && job.intervalSec <= 60) {
      subMinutePollers.push(job.id);
    }
    if (job.lastRc !== 0) {
      failingPollers.push(job.id);
    }
  }
  return {
    ok: subMinutePollers.length === 0 && failingPollers.length === 0,
    subMinutePollers,
    failingPollers,
  };
}

export interface PostOfficeProcessRow {
  readonly host: string;
  readonly pid: number;
  readonly port?: number;
  readonly role: 'hq' | 'secondary' | 'retired';
  readonly alive: boolean;
  readonly label?: string;
}

export interface DuplicatePostOfficeAudit {
  readonly ok: boolean;
  readonly hqActiveCount: number;
  readonly duplicates: readonly PostOfficeProcessRow[];
  readonly remediation: readonly { readonly host: string; readonly pid: number; readonly action: string }[];
}

/**
 * Pure audit for secondary/duplicate post office hygiene (e.g. a retired secondary machine still holding a live
 * `postoffice` listener while HQ owns the post office). Passes only when exactly one HQ post office is live and 0
 * secondary/retired listeners remain alive.
 */
export function auditDuplicatePostOffices(entries: readonly PostOfficeProcessRow[]): DuplicatePostOfficeAudit {
  const liveHq = entries.filter((row) => row.alive && row.role === 'hq');
  const duplicates = entries.filter((row) => row.alive && row.role !== 'hq');
  const remediation = duplicates.map((row) => ({
    host: row.host,
    pid: row.pid,
    action: row.label ? `bootout ${row.label} (pid ${row.pid}) on ${row.host}` : `stop postoffice pid ${row.pid} on ${row.host}`,
  }));
  return {
    ok: liveHq.length === 1 && duplicates.length === 0,
    hqActiveCount: liveHq.length,
    duplicates,
    remediation,
  };
}

/**
 * Single SSE-driven cross-kingdom mail relay subscriber (`GET /events`).
 * Relays matching messages immediately on arrival, tags `origin:<sourceHost>:<id>`, prevents ping-pong loops
 * and duplicates, persists cursor atomically only after target post succeeds, falls back to ledger drain during
 * SSE outage, and emits optional `msg.posted` trigger events on the target host.
 */
export function startSseMailRelay(options: SseMailRelayOptions): SseMailRelayHandle {
  const sourceHost = cleanHost(options.sourceHost);
  const targetHost = cleanHost(options.targetHost);
  const doFetch = options.fetch ?? fetch;
  const nowMs = options.nowMs ?? (() => Date.now());
  const ackOnSuccess = options.ackOnSuccess ?? true;
  const initialBackoff = options.backoff?.initialMs ?? 200;
  const maxBackoff = options.backoff?.maxMs ?? 15_000;
  const fallbackPollMs = options.fallbackPollMs ?? 500;
  const idleTimeoutMs = options.idleTimeoutMs ?? 10_000;
  const toSeats = options.toSeats?.map(canonicalSeatId) ?? [];
  const fromSeats = options.fromSeats?.map(canonicalSeatId) ?? [];

  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onOuterAbort, { once: true });
  if (options.signal?.aborted) controller.abort();
  const stopped = () => controller.signal.aborted;

  let cursor = readRelayCursor(options.cursorPath, sourceHost, targetHost) ?? options.initialCursor ?? 0;
  let mode: 'sse' | 'fallback-poll' = options.url ? 'sse' : 'fallback-poll';
  let connected = false;
  let relayed = 0;
  let skippedLoop = 0;
  let skippedDuplicate = 0;
  let failed = 0;
  let reconnects = 0;
  const latenciesMs: number[] = [];
  const records: RelayedRecord[] = [];
  const errors: string[] = [];

  const sleep = (ms: number) => new Promise<void>((resolve) => {
    if (stopped()) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', done);
      resolve();
    }
    controller.signal.addEventListener('abort', done, { once: true });
  });

  const advanceCursor = (id: number) => {
    if (id <= cursor) return;
    cursor = id;
    try { writeRelayCursor(options.cursorPath, sourceHost, targetHost, cursor); }
    catch (error) {
      debug.log(logTag, 'cursor-write-failed', { sourceHost, targetHost, cursor, error: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleMessage = (message: Message, via: 'sse' | 'fallback-poll'): boolean => {
    if (message.id <= cursor) return true;
    if (stopped()) return false;
    if (toSeats.length > 0 && !toSeats.includes(message.to)) {
      advanceCursor(message.id);
      return true;
    }
    if (fromSeats.length > 0 && !fromSeats.includes(message.from)) {
      advanceCursor(message.id);
      return true;
    }
    if (isRelayLoopMessage(message, targetHost)) {
      skippedLoop += 1;
      if (ackOnSuccess) options.sourceFallback?.ack?.(message.to, message.id);
      advanceCursor(message.id);
      return true;
    }
    const existing = options.target.findByOrigin(sourceHost, message.id);
    if (existing) {
      skippedDuplicate += 1;
      if (ackOnSuccess) options.sourceFallback?.ack?.(message.to, message.id);
      advanceCursor(message.id);
      return true;
    }
    const replyParent = message.replyTo !== undefined
      ? options.target.findByOrigin(sourceHost, message.replyTo)
      : null;
    const envelope = buildRelayedEnvelope(sourceHost, message, {
      ...(replyParent ? { replyToTargetId: replyParent.id } : {}),
    });
    try {
      const posted = options.target.post(envelope);
      const createdMs = Date.parse(message.createdAt);
      const latencyMs = Number.isFinite(createdMs) ? Math.max(0, nowMs() - createdMs) : 0;
      latenciesMs.push(latencyMs);
      relayed += 1;
      const record: RelayedRecord = {
        sourceHost,
        sourceId: message.id,
        targetId: posted.id,
        originRef: originRef(sourceHost, message.id),
        from: envelope.from,
        to: envelope.to,
        ...(replyParent ? { replyToTargetId: replyParent.id } : {}),
      };
      records.push(record);
      if (options.targetTriggerEventLedger) {
        try {
          appendTriggerEvent(options.targetTriggerEventLedger, 'msg.posted', {
            msgId: posted.id,
            sourceHost,
            sourceId: message.id,
            from: envelope.from,
            to: envelope.to,
            kind: envelope.kind ?? 'info',
            priority: envelope.priority ?? 2,
          });
        } catch (error) {
          debug.log(logTag, 'trigger-event-emit-failed', { sourceHost, sourceId: message.id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      debug.log(logTag, 'relayed', {
        sourceHost,
        targetHost,
        sourceId: message.id,
        targetId: posted.id,
        from: envelope.from,
        to: envelope.to,
        via,
        latencyMs,
      });
      options.onRelayed?.({ ...record, latencyMs });
      if (ackOnSuccess) options.sourceFallback?.ack?.(message.to, message.id);
      advanceCursor(message.id);
      return true;
    } catch (error) {
      failed += 1;
      const detail = `${sourceHost}#${message.id}: ${error instanceof Error ? error.message : String(error)}`;
      errors.push(detail);
      debug.log(logTag, 'relay-failed', { sourceHost, targetHost, sourceId: message.id, via, error: detail });
      return false;
    }
  };

  const drainFallback = () => {
    if (!options.sourceFallback) return;
    const seats = toSeats.length > 0 ? toSeats : ['OP'];
    for (const seat of seats) {
      const batch = options.sourceFallback.list(seat, cursor, 100);
      for (const message of batch) {
        if (!handleMessage(message, 'fallback-poll')) return;
      }
    }
  };

  const streamOnce = async (baseUrl: string): Promise<{ connected: boolean; unauthorized: boolean }> => {
    const targetUrl = new URL('/events', baseUrl);
    targetUrl.searchParams.set('since', String(cursor));
    if (toSeats.length > 0) targetUrl.searchParams.set('to', toSeats.join(','));
    if (fromSeats.length > 0) targetUrl.searchParams.set('from', fromSeats.join(','));
    const session = new AbortController();
    const onStop = () => session.abort();
    controller.signal.addEventListener('abort', onStop, { once: true });
    let sessionConnected = false;
    try {
      const token = options.token?.() ?? '';
      let connectTimer: ReturnType<typeof setTimeout> | undefined;
      const response = await Promise.race([
        doFetch(targetUrl, {
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            'Last-Event-ID': String(cursor),
          },
          signal: session.signal,
        }),
        new Promise<never>((_, reject) => {
          connectTimer = setTimeout(() => {
            session.abort();
            reject(new Error('SSE connect timeout'));
          }, idleTimeoutMs);
        }),
      ]).finally(() => clearTimeout(connectTimer));

      if (response.status === 401) return { connected: false, unauthorized: true };
      if (!response.ok || !response.body) return { connected: false, unauthorized: false };

      sessionConnected = true;
      connected = true;
      mode = 'sse';
      debug.log(logTag, 'connect', { sourceHost, targetHost, cursor, toSeats, fromSeats });

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let dataLines: string[] = [];

      const flushFrame = (): boolean => {
        if (dataLines.length === 0) return true;
        const payload = dataLines.join('\n');
        dataLines = [];
        try {
          const message = JSON.parse(payload) as Message;
          if (typeof message.id === 'number') return handleMessage(message, 'sse');
        } catch (error) {
          debug.log(logTag, 'parse-failed', { sourceHost, error: error instanceof Error ? error.message : String(error) });
        }
        return true;
      };

      for (;;) {
        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        const readResult = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            idleTimer = setTimeout(() => {
              session.abort();
              reject(new Error('SSE idle timeout'));
            }, idleTimeoutMs);
          }),
        ]).finally(() => clearTimeout(idleTimer));
        if (readResult.done) break;
        buffer += decoder.decode(readResult.value, { stream: true });
        for (;;) {
          const nl = buffer.indexOf('\n');
          if (nl === -1) break;
          const rawLine = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
          if (line === '') {
            if (!flushFrame()) {
              session.abort();
              return { connected: sessionConnected, unauthorized: false };
            }
            continue;
          }
          if (line.startsWith(':')) continue;
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
      flushFrame();
      return { connected: sessionConnected, unauthorized: false };
    } catch {
      return { connected: sessionConnected, unauthorized: false };
    } finally {
      connected = false;
      controller.signal.removeEventListener('abort', onStop);
    }
  };

  const loop = (async () => {
    let backoffMs = initialBackoff;
    while (!stopped()) {
      if (options.url) {
        const res = await streamOnce(options.url);
        if (stopped()) break;
        if (res.connected) backoffMs = initialBackoff;
        if (res.unauthorized) {
          mode = 'fallback-poll';
          drainFallback();
          await sleep(fallbackPollMs);
          continue;
        }
        mode = 'fallback-poll';
        reconnects += 1;
        drainFallback();
        await sleep(backoffMs);
        backoffMs = Math.min(maxBackoff, backoffMs * 2);
      } else {
        mode = 'fallback-poll';
        drainFallback();
        await sleep(fallbackPollMs);
      }
    }
  })();

  return {
    stats(): SseMailRelayStats {
      return {
        sourceHost,
        targetHost,
        cursor,
        mode,
        connected,
        relayed,
        skippedLoop,
        skippedDuplicate,
        failed,
        reconnects,
        latenciesMs: [...latenciesMs],
        p95LatencyMs: computeP95LatencyMs(latenciesMs),
        records: [...records],
        errors: [...errors],
      };
    },
    async stop(): Promise<void> {
      controller.abort();
      options.signal?.removeEventListener('abort', onOuterAbort);
      await loop;
    },
  };
}
