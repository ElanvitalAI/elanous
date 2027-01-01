// Claude Code stream-json event adapter -> HAND-CONTRACT §1d vocabulary
// (내부 문서 `HAND-CONTRACT` §1d · §2 ① · §13 HAND-ADAPTER-CLAUDE).
// Translates official unmodified `claude -p --verbose --output-format stream-json` frames
// into the closed 10-kind §1d event stream and wires `rate_limit_event` through
// `fuelSampleFromEvent` (src/kit/claude-hands/index.ts) into `usage.updated`.
import { readFileSync } from 'node:fs';
import { fuelSampleFromEvent, type FuelSample } from '../kit/claude-hands/index.js';
import type { HandEventSink, HandFailure, HandFailureClass } from './acp-hand-event-adapter.js';
import { HAND_1D_EVENT_KINDS, type Hand1dEventKind } from './codex-hand-event-adapter.js';

export { HAND_1D_EVENT_KINDS };
export type { Hand1dEventKind, HandEventSink, HandFailure, HandFailureClass };

/** Correspondence table from Claude Code stream-json frame keys to HAND-CONTRACT §1d event kinds. */
export const CLAUDE_1D_FRAME_MAP: Readonly<Record<string, Hand1dEventKind>> = {
  'system:init': 'session.updated',
  'system:status:requesting': 'turn.started',
  'stream_event:content_block_delta:text_delta': 'message.delta',
  'stream_event:content_block_start:tool_use': 'tool.updated',
  'assistant:tool_use': 'tool.updated',
  'assistant:plan_tool': 'plan.updated',
  'user:tool_result': 'tool.updated',
  'user:bash_tool_result': 'command.output',
  'control_request:can_use_tool': 'request.opened',
  'control_response': 'request.resolved',
  'rate_limit_event': 'usage.updated',
  'result:usage': 'usage.updated',
  'result': 'turn.terminal',
};

const PLAN_TOOL_NAMES = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate']);
const SHELL_TOOL_NAMES = new Set(['Bash', 'bash', 'Shell', 'shell', 'PowerShell']);
// SDK ApiKeySource values; arbitrary frame strings must never be copied as credentials.
const API_KEY_SOURCES = new Set(['ANTHROPIC_API_KEY', 'apiKeyHelper', '/login managed key', 'user', 'project', 'org', 'temporary']);

export interface ClaudeHandAdapterOptions {
  /** Logical account label attached to rate_limit_event FuelSample rows (default 'default'). */
  readonly account?: string;
  /** Clock used for FuelSample timestamps (injectable for deterministic replay). */
  readonly nowMs?: () => number;
}

export interface ClaudeRecordedEvent {
  readonly kind: string;
  readonly payload: unknown;
}

export type ClaudeFixtureReplayResult =
  | { readonly ok: true; readonly empty: boolean; readonly framesProcessed: number; readonly events: readonly ClaudeRecordedEvent[] }
  | { readonly ok: false; readonly error: string; readonly events: readonly ClaudeRecordedEvent[] };

type FailureResolution =
  | { readonly kind: 'classified'; readonly disposition: 'reusable' | 'broken'; readonly failure: HandFailure }
  | { readonly kind: 'quarantine'; readonly reason: 'unclassifiable_failure' | 'missing_reset_at' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validIsoTimestamp(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value.trim());
  if (!iso) return undefined;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function extractFuelResetIso(sample: FuelSample, rawInfo: Record<string, unknown>): string | undefined {
  const candidates: number[] = [];
  if (sample.windows.five_hour?.resetsAt) candidates.push(sample.windows.five_hour.resetsAt);
  if (sample.windows.seven_day?.resetsAt) candidates.push(sample.windows.seven_day.resetsAt);
  if (candidates.length > 0) {
    return new Date(Math.min(...candidates)).toISOString();
  }
  return validIsoTimestamp(rawInfo.resetsAt ?? rawInfo.resetAt);
}

function extractTextFromToolResult(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function classifyClaudeResultFailure(frame: Record<string, unknown>, lastResetAt?: string): FailureResolution {
  const subtype = typeof frame.subtype === 'string' ? frame.subtype : '';
  const terminalReason = typeof frame.terminal_reason === 'string' ? frame.terminal_reason : '';
  const apiStatus = typeof frame.api_error_status === 'number' ? frame.api_error_status : undefined;
  const errObj = isRecord(frame.error) ? frame.error : undefined;
  const rawFailure = isRecord(frame.failure) ? frame.failure : undefined;
  const rawClass = typeof rawFailure?.class === 'string'
    ? rawFailure.class
    : typeof errObj?.class === 'string'
      ? errObj.class
      : undefined;
  const message = typeof rawFailure?.message === 'string'
    ? rawFailure.message
    : typeof errObj?.message === 'string'
      ? errObj.message
      : typeof frame.result === 'string' && frame.result.trim()
        ? frame.result.trim()
        : subtype || terminalReason || 'claude turn failed';

  if (
    rawClass === 'usage_limit'
    || subtype === 'error_rate_limit'
    || terminalReason === 'rate_limit'
    || terminalReason === 'usage_limit'
    || apiStatus === 429
  ) {
    const resetAt = validIsoTimestamp(rawFailure?.resetAt ?? rawFailure?.resetsAt)
      ?? validIsoTimestamp(errObj?.resetAt ?? errObj?.resetsAt)
      ?? validIsoTimestamp(frame.resetAt ?? frame.resetsAt)
      ?? lastResetAt;
    if (!resetAt) return { kind: 'quarantine', reason: 'missing_reset_at' };
    return { kind: 'classified', disposition: 'reusable', failure: { class: 'usage_limit', message, resetAt } };
  }
  if (
    rawClass === 'auth'
    || subtype === 'error_auth'
    || terminalReason === 'authentication_failed'
    || apiStatus === 401
  ) {
    return { kind: 'classified', disposition: 'broken', failure: { class: 'auth', message } };
  }
  if (rawClass === 'timeout' || subtype === 'error_timeout' || terminalReason === 'timeout') {
    return { kind: 'classified', disposition: 'reusable', failure: { class: 'timeout', message } };
  }
  if (
    rawClass === 'policy'
    || subtype === 'error_max_turns'
    || subtype === 'error_max_budget_usd'
    || terminalReason === 'max_turns'
    || terminalReason === 'policy'
    || terminalReason === 'refusal'
  ) {
    return { kind: 'classified', disposition: 'reusable', failure: { class: 'policy', message } };
  }
  if (rawClass === 'protocol' || subtype === 'error_protocol' || terminalReason === 'protocol') {
    return { kind: 'classified', disposition: 'broken', failure: { class: 'protocol', message } };
  }
  if (rawClass === 'crash' || subtype === 'error_crash' || terminalReason === 'crash') {
    return { kind: 'classified', disposition: 'broken', failure: { class: 'crash', message } };
  }
  return { kind: 'quarantine', reason: 'unclassifiable_failure' };
}

/** One instance per Claude Code stream-json session. Unknown frames are ignored. */
export class ClaudeHandEventAdapter {
  private sessionId: string | undefined;
  private turnSeq = 0;
  private activeTurnId: string | undefined;
  private streamedTextForTurn = false;
  private readonly streamedToolIds = new Set<string>();
  private readonly toolNamesById = new Map<string, string>();
  private readonly pendingRequests = new Map<string, { readonly toolName: string }>();
  private lastResetAt: string | undefined;
  private lastFuelSample: FuelSample | undefined;
  private collectedText = '';
  private readonly account: string;
  private readonly nowMs: () => number;

  constructor(private readonly emit: HandEventSink, opts: ClaudeHandAdapterOptions = {}) {
    this.account = opts.account ?? 'default';
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  get currentSessionId(): string | undefined { return this.sessionId; }
  get currentTurnId(): string | undefined { return this.activeTurnId; }
  get agentText(): string { return this.collectedText; }
  get fuelSample(): FuelSample | undefined { return this.lastFuelSample; }

  private ensureTurnStarted(sessionId?: string): string {
    if (sessionId && !this.sessionId) this.sessionId = sessionId;
    if (!this.activeTurnId) {
      this.turnSeq += 1;
      this.activeTurnId = `turn-${this.turnSeq}`;
      this.streamedTextForTurn = false;
      this.streamedToolIds.clear();
      this.emit('turn.started', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        turnId: this.activeTurnId,
      });
    }
    return this.activeTurnId;
  }

  private emitToolUse(id: string, name: string, input: unknown, status: 'started' | 'updated'): void {
    this.toolNamesById.set(id, name);
    if (PLAN_TOOL_NAMES.has(name)) {
      const todos = isRecord(input) && Array.isArray(input.todos) ? input.todos : undefined;
      this.emit('plan.updated', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        turnId: this.activeTurnId,
        toolCallId: id,
        toolName: name,
        entries: todos ? todos.length : 1,
        ...(todos ? { todos } : {}),
      });
      return;
    }
    this.emit('tool.updated', {
      hand: 'claude-code',
      sessionId: this.sessionId,
      turnId: this.activeTurnId,
      toolCallId: id,
      toolName: name,
      status,
    });
  }

  /** Process one parsed JSON frame from `claude -p --verbose --output-format stream-json`. */
  frame(raw: unknown): void {
    if (!isRecord(raw) || typeof raw.type !== 'string') return;
    const frameSessionId = typeof raw.session_id === 'string' && raw.session_id ? raw.session_id : undefined;
    if (frameSessionId) this.sessionId = frameSessionId;

    switch (raw.type) {
      case 'system':
        this.handleSystem(raw);
        return;
      case 'stream_event':
        this.handleStreamEvent(raw);
        return;
      case 'assistant':
        this.handleAssistant(raw);
        return;
      case 'user':
        this.handleUser(raw);
        return;
      case 'control_request':
        this.handleControlRequest(raw);
        return;
      case 'control_response':
        this.handleControlResponse(raw);
        return;
      case 'rate_limit_event':
        this.handleRateLimitEvent(raw);
        return;
      case 'result':
        this.handleResult(raw);
        return;
      default:
        return;
    }
  }

  private handleSystem(raw: Record<string, unknown>): void {
    const subtype = typeof raw.subtype === 'string' ? raw.subtype : '';
    if (subtype === 'init') {
      const source = typeof raw.apiKeySource === 'string' ? raw.apiKeySource : '';
      const credentialPath = source === 'none' ? 'no-api-key-reported'
        : source === 'oauth' ? 'oauth-reported'
          : API_KEY_SOURCES.has(source) ? 'api-key-source-reported' : 'unknown';
      this.emit('session.updated', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        state: 'ready',
        ...(typeof raw.model === 'string' ? { model: raw.model } : {}),
        ...(typeof raw.permissionMode === 'string' ? { permissionMode: raw.permissionMode } : {}),
        ...(typeof raw.claude_code_version === 'string' ? { version: raw.claude_code_version } : {}),
        ...(credentialPath !== 'unknown' ? { apiKeySource: source } : {}),
        // A source alone does not prove a subscription or login identity.
        credentialPath,
      });
      return;
    }
    if (subtype === 'status' && raw.status === 'requesting') {
      this.ensureTurnStarted(this.sessionId);
    }
  }

  private handleStreamEvent(raw: Record<string, unknown>): void {
    const event = isRecord(raw.event) ? raw.event : undefined;
    if (!event || typeof event.type !== 'string') return;
    if (event.type === 'message_start') {
      this.ensureTurnStarted(this.sessionId);
      return;
    }
    if (event.type === 'content_block_start') {
      const block = isRecord(event.content_block) ? event.content_block : undefined;
      if (!block || typeof block.type !== 'string') return;
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        this.ensureTurnStarted(this.sessionId);
        this.streamedToolIds.add(block.id);
        this.emitToolUse(block.id, block.name, block.input, 'started');
      }
      return;
    }
    if (event.type === 'content_block_delta') {
      const delta = isRecord(event.delta) ? event.delta : undefined;
      if (!delta || delta.type !== 'text_delta' || typeof delta.text !== 'string' || !delta.text) return;
      this.ensureTurnStarted(this.sessionId);
      this.streamedTextForTurn = true;
      this.collectedText += delta.text;
      this.emit('message.delta', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        turnId: this.activeTurnId,
        delta: delta.text,
      });
    }
  }

  private handleAssistant(raw: Record<string, unknown>): void {
    const msg = isRecord(raw.message) ? raw.message : undefined;
    const content = msg && Array.isArray(msg.content) ? msg.content : [];
    if (content.length === 0) return;
    this.ensureTurnStarted(this.sessionId);
    for (const block of content) {
      if (!isRecord(block) || typeof block.type !== 'string') continue;
      if (block.type === 'text' && typeof block.text === 'string' && block.text && !this.streamedTextForTurn) {
        this.collectedText += block.text;
        this.emit('message.delta', {
          hand: 'claude-code',
          sessionId: this.sessionId,
          turnId: this.activeTurnId,
          delta: block.text,
        });
      } else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        if (this.streamedToolIds.has(block.id)) {
          // If plan tool arrived with empty input at content_block_start, emit populated plan update now.
          if (PLAN_TOOL_NAMES.has(block.name) && isRecord(block.input) && Array.isArray(block.input.todos)) {
            this.emitToolUse(block.id, block.name, block.input, 'updated');
          }
          continue;
        }
        this.streamedToolIds.add(block.id);
        this.emitToolUse(block.id, block.name, block.input, 'started');
      }
    }
  }

  private handleUser(raw: Record<string, unknown>): void {
    const msg = isRecord(raw.message) ? raw.message : undefined;
    const content = msg && Array.isArray(msg.content) ? msg.content : [];
    for (const block of content) {
      if (!isRecord(block) || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const toolName = this.toolNamesById.get(block.tool_use_id) ?? 'tool';
      const outputText = extractTextFromToolResult(block.content);
      if (SHELL_TOOL_NAMES.has(toolName) && outputText) {
        this.emit('command.output', {
          hand: 'claude-code',
          sessionId: this.sessionId,
          turnId: this.activeTurnId,
          toolCallId: block.tool_use_id,
          delta: outputText,
          isError: block.is_error === true,
        });
      }
      this.emit('tool.updated', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        turnId: this.activeTurnId,
        toolCallId: block.tool_use_id,
        toolName,
        status: block.is_error === true ? 'failed' : 'completed',
      });
    }
  }

  private handleControlRequest(raw: Record<string, unknown>): void {
    const req = isRecord(raw.request) ? raw.request : undefined;
    const requestId = typeof raw.request_id === 'string' ? raw.request_id : undefined;
    if (!req || req.subtype !== 'can_use_tool' || !requestId) return;
    this.ensureTurnStarted(this.sessionId);
    const toolName = typeof req.tool_name === 'string' ? req.tool_name : 'tool';
    this.pendingRequests.set(requestId, { toolName });
    this.emit('request.opened', {
      hand: 'claude-code',
      sessionId: this.sessionId,
      turnId: this.activeTurnId,
      id: requestId,
      subtype: req.subtype,
      toolName,
      input: req.input,
    });
  }

  private handleControlResponse(raw: Record<string, unknown>): void {
    const resp = isRecord(raw.response) ? raw.response : undefined;
    const requestId = typeof resp?.request_id === 'string'
      ? resp.request_id
      : typeof raw.request_id === 'string'
        ? raw.request_id
        : undefined;
    if (!requestId) return;
    const inner = isRecord(resp?.response) ? resp.response : resp;
    const behavior = inner && typeof inner.behavior === 'string' ? inner.behavior : undefined;
    const decision: 'allow' | 'deny' = behavior === 'allow' ? 'allow' : 'deny';
    this.requestResolved(requestId, decision, inner);
  }

  requestResolved(requestId: string, decision: 'allow' | 'deny', detail?: unknown): void {
    const pending = this.pendingRequests.get(requestId);
    this.pendingRequests.delete(requestId);
    this.emit('request.resolved', {
      hand: 'claude-code',
      sessionId: this.sessionId,
      turnId: this.activeTurnId,
      id: requestId,
      decision,
      ...(pending ? { toolName: pending.toolName } : {}),
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  private handleRateLimitEvent(raw: Record<string, unknown>): void {
    const sample = fuelSampleFromEvent(raw, this.account, this.nowMs());
    const info = isRecord(raw.rate_limit_info) ? raw.rate_limit_info : undefined;
    if (!sample || !info) return;
    this.lastFuelSample = sample;
    const resetAt = extractFuelResetIso(sample, info);
    if (resetAt) this.lastResetAt = resetAt;
    this.emit('usage.updated', {
      hand: 'claude-code',
      source: 'rate_limit_event',
      sessionId: this.sessionId,
      turnId: this.activeTurnId,
      account: sample.account,
      status: sample.status,
      overage: sample.overage,
      windows: sample.windows,
      ...(resetAt ? { resetAt } : {}),
    });
  }

  private handleResult(raw: Record<string, unknown>): void {
    const turnId = this.activeTurnId ?? this.ensureTurnStarted(this.sessionId);
    const usage = isRecord(raw.usage) ? raw.usage : undefined;
    if (usage) {
      this.emit('usage.updated', {
        hand: 'claude-code',
        source: 'result',
        sessionId: this.sessionId,
        turnId,
        tokens: {
          inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : 0,
          outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : 0,
          cacheReadTokens: typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0,
          cacheCreationTokens: typeof usage.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0,
        },
        ...(typeof raw.total_cost_usd === 'number' ? { totalCostUsd: raw.total_cost_usd } : {}),
      });
    }

    this.activeTurnId = undefined;
    this.streamedTextForTurn = false;
    this.streamedToolIds.clear();

    const subtype = typeof raw.subtype === 'string' ? raw.subtype : '';
    const terminalReason = typeof raw.terminal_reason === 'string' ? raw.terminal_reason : '';
    const isError = raw.is_error === true || (subtype !== '' && subtype !== 'success');

    if (!isError && subtype === 'success') {
      this.emit('turn.terminal', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        turnId,
        status: 'completed',
        disposition: 'reusable',
        ...(typeof raw.stop_reason === 'string' ? { stopReason: raw.stop_reason } : {}),
        ...(typeof raw.num_turns === 'number' ? { numTurns: raw.num_turns } : {}),
        ...(typeof raw.duration_ms === 'number' ? { durationMs: raw.duration_ms } : {}),
      });
      return;
    }

    if (subtype === 'interrupted' || terminalReason === 'interrupted') {
      this.emit('turn.terminal', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        turnId,
        status: 'interrupted',
        disposition: 'reusable',
      });
      return;
    }
    if (subtype === 'cancelled' || terminalReason === 'cancelled') {
      this.emit('turn.terminal', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        turnId,
        status: 'cancelled',
        disposition: 'reusable',
      });
      return;
    }

    const resolved = classifyClaudeResultFailure(raw, this.lastResetAt);
    if (resolved.kind === 'quarantine') {
      this.emit('turn.mapping_error', {
        hand: 'claude-code',
        sessionId: this.sessionId,
        turnId,
        reason: resolved.reason,
        raw,
      });
      return;
    }
    this.emit('turn.terminal', {
      hand: 'claude-code',
      sessionId: this.sessionId,
      turnId,
      status: 'failed',
      disposition: resolved.disposition,
      failure: resolved.failure,
    });
  }

  /** Unexpected stream close while a turn is active -> failed + crash + broken. */
  disconnected(detail = 'stream closed before result'): void {
    if (!this.activeTurnId) return;
    const turnId = this.activeTurnId;
    this.activeTurnId = undefined;
    this.streamedTextForTurn = false;
    this.streamedToolIds.clear();
    this.emit('turn.terminal', {
      hand: 'claude-code',
      sessionId: this.sessionId,
      turnId,
      status: 'failed',
      disposition: 'broken',
      failure: { class: 'crash', message: detail },
    });
  }
}

/** Replay an in-memory sequence of parsed Claude stream-json frames through ClaudeHandEventAdapter. */
export function replayClaudeStreamFixture(
  frames: readonly unknown[],
  opts: ClaudeHandAdapterOptions = {},
): ClaudeFixtureReplayResult {
  const events: ClaudeRecordedEvent[] = [];
  const adapter = new ClaudeHandEventAdapter((kind, payload) => events.push({ kind, payload }), opts);
  for (const [index, frame] of frames.entries()) {
    if (!isRecord(frame) || typeof frame.type !== 'string') {
      return { ok: false, error: `invalid claude fixture frame at index ${index}`, events };
    }
    if (frame.type === '__disconnected__') {
      adapter.disconnected(typeof frame.detail === 'string' ? frame.detail : undefined);
      continue;
    }
    adapter.frame(frame);
  }
  return { ok: true, empty: frames.length === 0, framesProcessed: frames.length, events };
}

/** Read and replay a JSONL Claude Code stream-json fixture file fail-closed. */
export function replayClaudeStreamFixtureFile(
  fixturePath: string,
  opts: ClaudeHandAdapterOptions & { readonly readFile?: (path: string) => string } = {},
): ClaudeFixtureReplayResult {
  const readFile = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  let raw: string;
  try {
    raw = readFile(fixturePath);
  } catch (error) {
    return {
      ok: false,
      error: `fixture read failed: ${error instanceof Error ? error.message : String(error)}`,
      events: [],
    };
  }
  const lines = raw.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) {
    return { ok: true, empty: true, framesProcessed: 0, events: [] };
  }
  const frames: unknown[] = [];
  for (const [index, line] of lines.entries()) {
    try {
      frames.push(JSON.parse(line));
    } catch (error) {
      return {
        ok: false,
        error: `fixture parse failed at line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
        events: [],
      };
    }
  }
  return replayClaudeStreamFixture(frames, opts);
}
