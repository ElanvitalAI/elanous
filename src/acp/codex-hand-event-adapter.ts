// Codex app-server notification classifier & thin 1d event bridge
// (내부 문서 `HAND-CONTRACT` §1d · §2 ② · HAND-ADAPTER-CODEX).
// Reuses the existing CodexAppServerClient via `attachCodexHandEventAdapter` —
// zero new JSON-RPC clients or transport code.
// Keep protocol payloads intact so downstream ledgers/quarantine can validate them.
import { readFileSync } from 'node:fs';
import type { HandEventSink, HandFailure, HandFailureClass } from './acp-hand-event-adapter.js';

export type { HandEventSink, HandFailure, HandFailureClass };
export type CodexEventSink = HandEventSink;

/** Closed set of HAND-CONTRACT §1d hand event kinds. */
export const HAND_1D_EVENT_KINDS = [
  'session.updated',
  'turn.started',
  'message.delta',
  'tool.updated',
  'command.output',
  'request.opened',
  'request.resolved',
  'plan.updated',
  'usage.updated',
  'turn.terminal',
] as const;

export type Hand1dEventKind = typeof HAND_1D_EVENT_KINDS[number];

/** Codex app-server v2 notification method -> HAND-CONTRACT §1d event kind correspondence table. */
export const CODEX_1D_NOTIFICATION_MAP: Readonly<Record<string, Hand1dEventKind>> = {
  'thread/started': 'session.updated',
  'thread/status/changed': 'session.updated',
  'turn/started': 'turn.started',
  'item/agentMessage/delta': 'message.delta',
  'item/started': 'tool.updated',
  'item/completed': 'tool.updated',
  'item/fileChange/outputDelta': 'tool.updated',
  'item/commandExecution/outputDelta': 'command.output',
  'turn/plan/updated': 'plan.updated',
  'item/plan/delta': 'plan.updated',
  'thread/tokenUsage/updated': 'usage.updated',
  'account/rateLimits/updated': 'usage.updated',
};

/** Codex app-server server-originated request methods mapped to request.opened / request.resolved. */
export const CODEX_1D_REQUEST_METHODS: ReadonlySet<string> = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'item/tool/requestUserInput',
]);

const STRUCTURED_FAILURE_MAP: Readonly<Record<string, { class: HandFailureClass; disposition: 'reusable' | 'broken' }>> = {
  usage_limit: { class: 'usage_limit', disposition: 'reusable' },
  usageLimitExceeded: { class: 'usage_limit', disposition: 'reusable' },
  auth: { class: 'auth', disposition: 'broken' },
  unauthorized: { class: 'auth', disposition: 'broken' },
  protocol: { class: 'protocol', disposition: 'broken' },
  crash: { class: 'crash', disposition: 'broken' },
  timeout: { class: 'timeout', disposition: 'reusable' },
  policy: { class: 'policy', disposition: 'reusable' },
};

function validIsoTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value.trim());
  if (!iso) return undefined;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

type StructuredFailureResolution =
  | { kind: 'classified'; disposition: 'reusable' | 'broken'; failure: HandFailure }
  | { kind: 'quarantine'; reason: 'unclassifiable_failure' | 'missing_reset_at' };

function classifyStructuredTurnFailure(turn: Record<string, unknown>): StructuredFailureResolution {
  const err = isRecord(turn.error) ? turn.error : undefined;
  const rawFailure = isRecord(turn.failure) ? turn.failure : undefined;
  const rawTag = typeof rawFailure?.class === 'string'
    ? rawFailure.class
    : typeof err?.class === 'string'
      ? err.class
      : typeof err?.codexErrorInfo === 'string'
        ? err.codexErrorInfo
        : isRecord(err?.codexErrorInfo) && typeof err.codexErrorInfo.type === 'string'
          ? err.codexErrorInfo.type
          : undefined;
  const mapped = rawTag ? STRUCTURED_FAILURE_MAP[rawTag] : undefined;
  if (!mapped) return { kind: 'quarantine', reason: 'unclassifiable_failure' };
  const message = typeof rawFailure?.message === 'string'
    ? rawFailure.message
    : typeof err?.message === 'string'
      ? err.message
      : rawTag ?? mapped.class;
  if (mapped.class === 'usage_limit') {
    const resetAt = validIsoTimestamp(rawFailure?.resetAt)
      ?? validIsoTimestamp(err?.resetAt)
      ?? validIsoTimestamp(err?.resetsAt)
      ?? (isRecord(err?.codexErrorInfo) ? validIsoTimestamp(err.codexErrorInfo.resetAt ?? err.codexErrorInfo.resetsAt) : undefined);
    if (!resetAt) return { kind: 'quarantine', reason: 'missing_reset_at' };
    return { kind: 'classified', disposition: mapped.disposition, failure: { class: 'usage_limit', message, resetAt } };
  }
  return { kind: 'classified', disposition: mapped.disposition, failure: { class: mapped.class, message } };
}

/** One instance per app-server stream. Unknown notifications are ignored. */
export class CodexHandEventAdapter {
  private readonly active = new Map<string, string>();
  constructor(private readonly emit: CodexEventSink) {}

  notification(method: string, params: unknown): void {
    if (!isRecord(params)) return;
    const threadId = typeof params.threadId === 'string' ? params.threadId : undefined;
    const turn = isRecord(params.turn) ? params.turn : undefined;
    if (method === 'turn/started') {
      if (!threadId || !turn || typeof turn.id !== 'string') return;
      this.active.set(threadId, turn.id);
    }
    if (method === 'turn/completed') {
      if (!threadId || !turn || typeof turn.id !== 'string' || this.active.get(threadId) !== turn.id) return;
      const status = turn.status;
      if (status !== 'completed' && status !== 'interrupted' && status !== 'cancelled' && status !== 'failed') return;
      this.active.delete(threadId);
      if (status === 'failed') {
        const resolved = classifyStructuredTurnFailure(turn);
        if (resolved.kind === 'quarantine') {
          this.emit('turn.mapping_error', { threadId, turnId: turn.id, reason: resolved.reason, method, params });
          return;
        }
        this.emit('turn.terminal', {
          threadId,
          turnId: turn.id,
          status: 'failed',
          disposition: resolved.disposition,
          failure: resolved.failure,
        });
        return;
      }
      this.emit('turn.terminal', { threadId, turnId: turn.id, status, disposition: 'reusable' });
      return;
    }
    if (method === 'item/started' || method === 'item/completed') {
      const item = isRecord(params.item) ? params.item : undefined;
      // Message/plan/reasoning items have their own event streams.
      if (!item || typeof item.type !== 'string' || ['agentMessage', 'userMessage', 'plan', 'reasoning'].includes(item.type)) return;
    }
    const kind = CODEX_1D_NOTIFICATION_MAP[method];
    if (kind) this.emit(kind, { method, params });
  }

  requestOpened(id: string | number, method: string, params: unknown): void {
    if (CODEX_1D_REQUEST_METHODS.has(method)) this.emit('request.opened', { id, method, params });
  }

  requestResolved(id: string | number, method: string, response: unknown): void {
    if (CODEX_1D_REQUEST_METHODS.has(method)) this.emit('request.resolved', { id, method, response });
  }

  /** An unexpected transport close cannot leave a turn awaiting completion. */
  disconnected(): void {
    for (const [threadId, turnId] of this.active) {
      this.emit('turn.terminal', { threadId, turnId, status: 'failed', disposition: 'broken', failure: { class: 'crash' } });
    }
    this.active.clear();
  }
}

/** Minimal listener surface implemented by the existing CodexAppServerClient (zero new JSON-RPC client). */
export interface CodexAppServerEventSource {
  onNotification(method: string, cb: (params: unknown) => void): () => void;
  onExit?(cb: (code: number | null, signal: NodeJS.Signals | null) => void): () => void;
}

/** Bridge an existing CodexAppServerClient stream into a §1d HandEventSink without creating any new client. */
export function attachCodexHandEventAdapter(
  client: CodexAppServerEventSource,
  emit: CodexEventSink,
): { readonly adapter: CodexHandEventAdapter; dispose(): void } {
  const adapter = new CodexHandEventAdapter(emit);
  const methods = [...Object.keys(CODEX_1D_NOTIFICATION_MAP), 'turn/completed'];
  const unsubs = methods.map((method) => client.onNotification(method, (params) => adapter.notification(method, params)));
  if (client.onExit) {
    unsubs.push(client.onExit(() => adapter.disconnected()));
  }
  return {
    adapter,
    dispose() {
      for (const unsub of unsubs.splice(0)) unsub();
    },
  };
}

export type CodexFixtureFrame =
  | { readonly type: 'notification'; readonly method: string; readonly params: unknown }
  | { readonly type: 'requestOpened'; readonly id: string | number; readonly method: string; readonly params: unknown }
  | { readonly type: 'requestResolved'; readonly id: string | number; readonly method: string; readonly response: unknown }
  | { readonly type: 'disconnected' };

export interface CodexRecordedEvent {
  readonly kind: string;
  readonly payload: unknown;
  /** HAND-ADAPTER-CODEX: the fixture frame (0-based) and its app-server method that produced this event (replay only). */
  readonly frame?: number;
  readonly method?: string;
}

export type CodexFixtureReplayResult =
  | { readonly ok: true; readonly empty: boolean; readonly framesProcessed: number; readonly events: readonly CodexRecordedEvent[] }
  | { readonly ok: false; readonly error: string; readonly events: readonly CodexRecordedEvent[] };

/** Replay an in-memory sequence of app-server fixture frames through CodexHandEventAdapter. */
export function replayCodexFixture(frames: readonly CodexFixtureFrame[]): CodexFixtureReplayResult {
  const events: CodexRecordedEvent[] = [];
  // each event carries the frame that produced it, so a replay can be printed row by row against the 1d table
  let at: { frame: number; method: string } = { frame: -1, method: '' };
  const adapter = new CodexHandEventAdapter((kind, payload) => events.push({ kind, payload, frame: at.frame, method: at.method }));
  for (const [index, frame] of frames.entries()) {
    const rec = isRecord(frame) ? frame as Record<string, unknown> : {};
    at = { frame: index, method: typeof rec.method === 'string' ? rec.method : typeof rec.type === 'string' ? rec.type : '' };
    if (!isRecord(frame) || typeof frame.type !== 'string') {
      return { ok: false, error: `invalid fixture frame at index ${index}`, events };
    }
    if (frame.type === 'notification') {
      if (typeof frame.method !== 'string') return { ok: false, error: `frame ${index}: notification missing method`, events };
      adapter.notification(frame.method, frame.params);
    } else if (frame.type === 'requestOpened') {
      if ((typeof frame.id !== 'string' && typeof frame.id !== 'number') || typeof frame.method !== 'string') {
        return { ok: false, error: `frame ${index}: requestOpened missing id/method`, events };
      }
      adapter.requestOpened(frame.id, frame.method, frame.params);
    } else if (frame.type === 'requestResolved') {
      if ((typeof frame.id !== 'string' && typeof frame.id !== 'number') || typeof frame.method !== 'string') {
        return { ok: false, error: `frame ${index}: requestResolved missing id/method`, events };
      }
      adapter.requestResolved(frame.id, frame.method, frame.response);
    } else if (frame.type === 'disconnected') {
      adapter.disconnected();
    } else {
      return { ok: false, error: `frame ${index}: unknown frame type ${String((frame as Record<string, unknown>).type)}`, events };
    }
  }
  return { ok: true, empty: frames.length === 0, framesProcessed: frames.length, events };
}

/** Read and replay a JSONL app-server fixture file; read/parse failures return explicit ok:false results. */
export function replayCodexFixtureFile(
  fixturePath: string,
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): CodexFixtureReplayResult {
  let raw: string;
  try {
    raw = readFile(fixturePath);
  } catch (error) {
    return { ok: false, error: `fixture read failed: ${error instanceof Error ? error.message : String(error)}`, events: [] };
  }
  const lines = raw.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    return { ok: true, empty: true, framesProcessed: 0, events: [] };
  }
  const frames: CodexFixtureFrame[] = [];
  for (const [index, line] of lines.entries()) {
    try {
      frames.push(JSON.parse(line) as CodexFixtureFrame);
    } catch (error) {
      return { ok: false, error: `fixture parse failed at line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`, events: [] };
    }
  }
  return replayCodexFixture(frames);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
