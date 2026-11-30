// ACP hand event adapter — translates one ACP turn (session/update stream,
// session/request_permission, the prompt result or its error) into the hand
// contract vocabulary (내부 문서 `HAND-CONTRACT` §1d). Transport-generic:
// any ACP hand (agy first · AGY-ACP-HAND-ADAPTER 12-01) reuses it; the
// per-hand difference is only the backend spec handed to the runner.
// Event kinds match src/acp/codex-hand-event-adapter.ts so one sink serves both.
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { classifyDestructive } from '../ask-user-question/guardian.js';

export type HandEventSink = (kind: string, payload: unknown) => void;

export type HandFailureClass = 'usage_limit' | 'auth' | 'protocol' | 'crash' | 'timeout' | 'policy';

export interface HandFailure { class: HandFailureClass; message: string; resetAt?: string }

export interface HandPermissionRequest { title: string; kind?: string; rawInput?: unknown }

export interface HandPermissionDecision { decision: 'allow' | 'deny'; reason: string; command?: string }

/** Commands a hand may never run even under auto-approval. The shared
 *  guardian list covers rm -rf · force push · reset --hard · DROP …; these
 *  are the federation rules on top (no pkill/killall · no gh pr merge). */
const HAND_EXTRA_DENY: ReadonlyArray<{ re: RegExp; reason: string }> = [
  { re: /\b(?:pkill|killall)\b/, reason: 'pkill/killall (exact PID only)' },
  { re: /\bgh\s+pr\s+merge\b/, reason: 'gh pr merge (landing is the judge lane)' },
  { re: /\bgit\s+push\b[^|;]*\s--force-with-lease\b/, reason: 'force push' },
];

const COMMAND_KEYS = ['command', 'cmd', 'CommandLine', 'commandLine', 'Command', 'script'] as const;

function commandText(rawInput: unknown): string | undefined {
  if (typeof rawInput === 'string') return rawInput;
  if (!isRecord(rawInput)) return undefined;
  for (const key of COMMAND_KEYS) {
    const value = rawInput[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (Array.isArray(value) && value.every((part) => typeof part === 'string')) return value.join(' ');
  }
  return undefined;
}

/** Auto-approval policy (12-01 decision: agy runs approved · destructive commands refused).
 *  Pure: execute-class requests are scanned against the destructive list —
 *  the command field when present, otherwise the whole raw input (fail-closed).
 *  Read/edit/search/fetch requests are allowed. */
export function decideHandPermission(req: HandPermissionRequest): HandPermissionDecision {
  const command = commandText(req.rawInput);
  const executes = req.kind === 'execute' || req.kind === undefined || req.kind === 'other' || command !== undefined;
  if (!executes) return { decision: 'allow', reason: `kind=${req.kind}` };
  const scanned = command ?? `${req.title} ${safeJson(req.rawInput)}`;
  const finding = classifyDestructive(scanned);
  if (finding && finding.severity === 'destructive') return { decision: 'deny', reason: finding.reason, ...(command ? { command } : {}) };
  const extra = HAND_EXTRA_DENY.find((rule) => rule.re.test(scanned));
  if (extra) return { decision: 'deny', reason: extra.reason, ...(command ? { command } : {}) };
  return { decision: 'allow', reason: finding ? `allowed:${finding.reason}` : 'no destructive match', ...(command ? { command } : {}) };
}

/** Failure class from a thrown prompt/handshake error. Only structured or
 *  unambiguous provider wording is classified; everything else is a crash. */
export function classifyHandFailure(error: unknown, now: () => Date = () => new Date()): HandFailure {
  const message = errorText(error);
  const code = isRecord(error) && typeof error.code === 'number' ? error.code : undefined;
  if (/RESOURCE_EXHAUSTED|quota|rate[ _-]?limit|\b429\b|usage limit|too many requests/i.test(message)) {
    const resetAt = parseResetAt(message, now());
    return { class: 'usage_limit', message, ...(resetAt ? { resetAt } : {}) };
  }
  if (/timeout|timed out/i.test(message)) return { class: 'timeout', message };
  if (/auth(?:entication)? required|unauthori[sz]ed|\b401\b|log ?in required|please visit the url to log in/i.test(message) || code === -32000) {
    return { class: 'auth', message };
  }
  if (code !== undefined && code <= -32600 && code >= -32700) return { class: 'protocol', message };
  return { class: 'crash', message };
}

function parseResetAt(message: string, now: Date): string | undefined {
  const iso = message.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/);
  if (iso && Number.isFinite(Date.parse(iso[1]!))) return new Date(Date.parse(iso[1]!)).toISOString();
  const seconds = message.match(/(?:retry|reset)[^0-9]{0,24}(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?)?)?\b/i);
  if (seconds) return new Date(now.getTime() + Math.round(Number(seconds[1]) * 1000)).toISOString();
  return undefined;
}

/** One instance per ACP hand turn. Collects the agent text and the last
 *  usage figures so the runner can write a receipt. */
export class AcpHandEventAdapter {
  private text = '';
  private terminal = false;
  private contextUsage: { used: number; size: number } | undefined;
  private requestSeq = 0;
  constructor(private readonly emit: HandEventSink, private readonly ids: { hand: string; sessionId?: string; turnId?: string } = { hand: 'acp' }) {}

  get agentText(): string { return this.text; }
  get context(): { used: number; size: number } | undefined { return this.contextUsage; }

  sessionOpened(sessionId: string, cwd: string, extra: Record<string, unknown> = {}): void {
    this.ids.sessionId = sessionId;
    this.emit('session.updated', { hand: this.ids.hand, sessionId, cwd, state: 'ready', ...extra });
  }

  turnStarted(turnId: string): void {
    this.ids.turnId = turnId;
    this.emit('turn.started', { hand: this.ids.hand, sessionId: this.ids.sessionId, turnId });
  }

  update(update: SessionUpdate): void {
    const base = { hand: this.ids.hand, sessionId: this.ids.sessionId, turnId: this.ids.turnId };
    const u = update as SessionUpdate & Record<string, unknown>;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const content = u.content;
        if (isRecord(content) && content.type === 'text' && typeof content.text === 'string' && content.text) {
          this.text += content.text;
          this.emit('message.delta', { ...base, delta: content.text });
        }
        return;
      }
      case 'tool_call':
      case 'tool_call_update':
        this.emit('tool.updated', {
          ...base, toolCallId: u.toolCallId, status: u.status ?? null, kind: u.kind ?? null,
          title: typeof u.title === 'string' ? u.title.slice(0, 200) : null,
        });
        return;
      case 'plan':
        this.emit('plan.updated', { ...base, entries: Array.isArray(u.entries) ? u.entries.length : 0 });
        return;
      default:
        break;
    }
    // ACP `usage_update` (context window) is newer than our SDK pin's union.
    if ((u.sessionUpdate as string) === 'usage_update' && typeof u.used === 'number' && typeof u.size === 'number') {
      this.contextUsage = { used: u.used, size: u.size };
      this.emit('usage.updated', { ...base, context: { used: u.used, size: u.size } });
    }
  }

  requestOpened(req: HandPermissionRequest): number {
    const id = ++this.requestSeq;
    this.emit('request.opened', {
      hand: this.ids.hand, sessionId: this.ids.sessionId, turnId: this.ids.turnId, id,
      kind: req.kind ?? null, title: req.title.slice(0, 200),
    });
    return id;
  }

  requestResolved(id: number, decision: HandPermissionDecision): void {
    this.emit('request.resolved', { hand: this.ids.hand, sessionId: this.ids.sessionId, turnId: this.ids.turnId, id, ...decision });
  }

  /** Prompt result → terminal. `usage` is the ACP PromptResponse.usage when the peer sends it. */
  completed(stopReason: string, usage?: unknown): void {
    if (this.terminal) return;
    if (isRecord(usage)) this.emit('usage.updated', { hand: this.ids.hand, sessionId: this.ids.sessionId, turnId: this.ids.turnId, tokens: usage });
    this.terminal = true;
    const base = { hand: this.ids.hand, sessionId: this.ids.sessionId, turnId: this.ids.turnId, stopReason };
    if (stopReason === 'cancelled') { this.emit('turn.terminal', { ...base, status: 'cancelled', disposition: 'reusable' }); return; }
    if (stopReason === 'refusal') {
      this.emit('turn.terminal', { ...base, status: 'failed', disposition: 'reusable', failure: { class: 'policy', message: 'agent refused' } });
      return;
    }
    this.emit('turn.terminal', { ...base, status: 'completed', disposition: 'reusable' });
  }

  /** A thrown prompt/handshake error. The runner tears the child down, so the session is broken. */
  failed(error: unknown, now?: () => Date): HandFailure {
    const failure = classifyHandFailure(error, now);
    if (!this.terminal) {
      this.terminal = true;
      this.emit('turn.terminal', {
        hand: this.ids.hand, sessionId: this.ids.sessionId, turnId: this.ids.turnId,
        status: 'failed', disposition: 'broken', failure,
      });
    }
    return failure;
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const data = (error as Error & { data?: unknown }).data;
    return data === undefined ? error.message : `${error.message} ${safeJson(data)}`;
  }
  if (isRecord(error) && typeof error.message === 'string') return `${error.message} ${safeJson(error.data)}`;
  return String(error);
}

function safeJson(value: unknown): string {
  try { return JSON.stringify(value) ?? ''; } catch { return ''; }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
