// CLI-HOOK-STATE (0.4.12): translate Claude Code hooks (Stop · Notification · PreToolUse · UserPromptSubmit)
// and Codex CLI notify payloads into canonical els structured state events (AgentEventFrame / SeatState)
// over ELANOUS_EVENT_SOCKET — replacing brittle screen scraping with authoritative structured state.

import {
  createAgentEventEmitter,
  type AgentEventEmitter,
  type AgentEventEmitterOpts,
} from '../agent-events/emit.js';
import {
  ENV_EVENT_PANE,
  ENV_EVENT_SOCKET,
  ENV_EVENT_WS,
  legacyAgentState,
  type AgentState,
  type BlockReason,
  type SeatState,
} from '../agent-events/protocol.js';
import { redactSecretText } from '../debug/log.js';
import { looksSecret } from '../agent-events/secret-shape.js';
import type { AgentStatus } from './runtime-adapters/types.js';

export type CliHookSource = 'claude' | 'codex';

export interface StructuredHookState {
  readonly source: CliHookSource;
  readonly hookName: string;
  readonly agentState: AgentState;
  readonly seatState: SeatState;
  readonly reason?: BlockReason;
  readonly detail?: string;
}

function sanitizeDetail(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = redactSecretText(raw).replace(/\s+/g, ' ').trim().slice(0, 180); // 출처: CLI-HOOK-STATE — bounded single-line detail under protocol.ts 200-char cap
  if (!cleaned) return undefined;
  if (looksSecret(cleaned)) return '[redacted]';
  return cleaned;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function parseJsonInput(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      return asRecord(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  return asRecord(raw);
}

/**
 * Parse a Claude Code hook JSON payload (`Stop`, `SubagentStop`, `Notification`, `PreToolUse`, `UserPromptSubmit`).
 * Returns null for unrecognized or malformed payloads (fail-soft).
 */
export function parseClaudeHookPayload(raw: unknown): StructuredHookState | null {
  const data = parseJsonInput(raw);
  if (!data) return null;
  const eventName = typeof data.hook_event_name === 'string'
    ? data.hook_event_name.trim()
    : typeof data.event === 'string'
      ? data.event.trim()
      : '';
  if (!eventName) return null;

  switch (eventName) {
    case 'Stop':
    case 'SubagentStop': {
      const reasonDetail = sanitizeDetail(data.reason ?? data.stop_reason ?? 'turn complete');
      return {
        source: 'claude',
        hookName: eventName,
        agentState: 'done',
        seatState: 'IDLE',
        ...(reasonDetail ? { detail: reasonDetail } : {}),
      };
    }

    case 'Notification': {
      const notifType = typeof data.notification_type === 'string' ? data.notification_type.trim().toLowerCase() : '';
      const message = typeof data.message === 'string' ? data.message : typeof data.title === 'string' ? data.title : '';
      const detail = sanitizeDetail(message || notifType || 'notification');
      const isPermission = notifType === 'permission_prompt'
        || /permission|approv|allow|confirm|proceed/i.test(message);
      if (isPermission) {
        return {
          source: 'claude',
          hookName: eventName,
          agentState: 'waiting-input',
          seatState: 'WAITING_APPROVAL',
          reason: 'APPROVAL_PENDING',
          ...(detail ? { detail } : {}),
        };
      }
      if (notifType === 'idle_prompt' || notifType === 'elicitation_dialog' || /waiting|input|question/i.test(message)) {
        return {
          source: 'claude',
          hookName: eventName,
          agentState: 'waiting-input',
          seatState: 'WAITING_REPLY',
          reason: 'HUMAN_DECISION',
          ...(detail ? { detail } : {}),
        };
      }
      return {
        source: 'claude',
        hookName: eventName,
        agentState: 'working',
        seatState: 'WORKING',
        ...(detail ? { detail } : {}),
      };
    }

    case 'PreToolUse':
    case 'PostToolUse':
    case 'UserPromptSubmit': {
      const toolName = sanitizeDetail(data.tool_name ?? data.tool ?? eventName);
      return {
        source: 'claude',
        hookName: eventName,
        agentState: 'working',
        seatState: 'WORKING',
        ...(toolName ? { detail: toolName } : {}),
      };
    }

    case 'SessionEnd': {
      return {
        source: 'claude',
        hookName: eventName,
        agentState: 'exited',
        seatState: 'EXITED',
      };
    }

    default:
      return null;
  }
}

/**
 * Parse a Codex CLI `notify` JSON payload (`agent-turn-complete`, `approval-requested`, `turn-started`, `turn-failed`, etc.).
 * Returns null for unrecognized or malformed payloads (fail-soft).
 */
export function parseCodexNotifyPayload(raw: unknown): StructuredHookState | null {
  const data = parseJsonInput(raw);
  if (!data) return null;
  const rawType = typeof data.type === 'string'
    ? data.type.trim()
    : typeof data.event === 'string'
      ? data.event.trim()
      : '';
  if (!rawType) return null;
  const normalized = rawType.toLowerCase();

  if (normalized === 'agent-turn-complete' || normalized === 'turn-complete' || normalized === 'task-complete') {
    const detail = sanitizeDetail(data['last-assistant-message'] ?? data.summary ?? 'turn complete');
    return {
      source: 'codex',
      hookName: rawType,
      agentState: 'done',
      seatState: 'IDLE',
      ...(detail ? { detail } : {}),
    };
  }

  if (
    normalized === 'approval-requested'
    || normalized === 'permission-requested'
    || normalized === 'exec-approval-request'
    || normalized === 'apply-patch-approval-request'
    || normalized.includes('approval')
  ) {
    const detail = sanitizeDetail(data.command ?? data.message ?? data.reason ?? 'approval requested');
    return {
      source: 'codex',
      hookName: rawType,
      agentState: 'waiting-input',
      seatState: 'WAITING_APPROVAL',
      reason: 'APPROVAL_PENDING',
      ...(detail ? { detail } : {}),
    };
  }

  if (normalized === 'turn-started' || normalized === 'agent-turn-start' || normalized === 'task-started') {
    const detail = sanitizeDetail(data['turn-id'] ?? data.turnId ?? 'working');
    return {
      source: 'codex',
      hookName: rawType,
      agentState: 'working',
      seatState: 'WORKING',
      ...(detail ? { detail } : {}),
    };
  }

  if (normalized === 'turn-failed' || normalized === 'error' || normalized === 'agent-turn-error') {
    const detail = sanitizeDetail(data.error ?? data.message ?? 'codex error');
    return {
      source: 'codex',
      hookName: rawType,
      agentState: 'blocked',
      seatState: 'BLOCKED',
      reason: 'PROVIDER_ERROR',
      ...(detail ? { detail } : {}),
    };
  }

  return null;
}

/** Dispatch parser by source (`claude` or `codex`). */
export function parseCliHookPayload(source: CliHookSource, raw: unknown): StructuredHookState | null {
  return source === 'claude' ? parseClaudeHookPayload(raw) : parseCodexNotifyPayload(raw);
}

/** Map canonical structured SeatState / AgentState to the els agents-panel `AgentStatus`. */
export function structuredHookToAgentStatus(hook: Pick<StructuredHookState, 'seatState' | 'agentState'>): AgentStatus {
  switch (hook.seatState) {
    case 'WAITING_APPROVAL':
    case 'WAITING_REPLY':
    case 'BLOCKED':
      return 'asking';
    case 'WORKING':
    case 'STALLED':
      return 'busy';
    case 'IDLE':
      return 'idle';
    case 'EXITED':
      return 'exited';
  }
}

/**
 * Prefer authoritative structured CLI hook state over screen-scraped heuristics whenever a fresh hook
 * state is available; fall back to `screenFallback` only when no structured hook state is present (or stale).
 */
export function resolvePaneAgentStatus(opts: {
  readonly hookState?: (Pick<StructuredHookState, 'seatState' | 'agentState'> & { readonly atMs: number }) | null;
  readonly screenFallback: AgentStatus;
  readonly exited?: boolean;
  readonly nowMs?: number;
  readonly maxHookAgeMs?: number;
}): { readonly status: AgentStatus; readonly source: 'hook' | 'screen' | 'exited' } {
  if (opts.exited) return { status: 'exited', source: 'exited' };
  const hook = opts.hookState;
  if (hook) {
    const stale = opts.maxHookAgeMs !== undefined
      && opts.nowMs !== undefined
      && (opts.nowMs - hook.atMs) > opts.maxHookAgeMs;
    if (!stale) {
      return { status: structuredHookToAgentStatus(hook), source: 'hook' };
    }
  }
  return { status: opts.screenFallback, source: 'screen' };
}

/** Emit a parsed CLI hook state to els via the canonical AgentEventEmitter. */
export async function emitCliHookState(input: {
  readonly source: CliHookSource;
  readonly payload: unknown;
  readonly emitter?: AgentEventEmitter;
  readonly env?: Record<string, string | undefined>;
  readonly emitterOpts?: Partial<AgentEventEmitterOpts>;
}): Promise<{ readonly emitted: boolean; readonly parsed: StructuredHookState | null }> {
  const parsed = parseCliHookPayload(input.source, input.payload);
  if (!parsed) return { emitted: false, parsed: null };

  let emitter = input.emitter;
  if (!emitter) {
    const env = input.env ?? process.env;
    const socketPath = input.emitterOpts?.socketPath ?? env[ENV_EVENT_SOCKET]?.trim() ?? env.ELANOUS_ELS_SOCKET?.trim() ?? '';
    const ws = input.emitterOpts?.ws ?? env[ENV_EVENT_WS]?.trim() ?? env.ELANOUS_ELS_WS?.trim() ?? '';
    const pane = input.emitterOpts?.pane ?? env[ENV_EVENT_PANE]?.trim() ?? env.ELANOUS_ELS_PANE?.trim() ?? '';
    if (!socketPath || !ws) return { emitted: false, parsed };
    emitter = createAgentEventEmitter({
      ws,
      socketPath,
      ...(pane ? { pane } : {}),
      ...(input.emitterOpts?.send ? { send: input.emitterOpts.send } : {}),
      ...(input.emitterOpts?.now ? { now: input.emitterOpts.now } : {}),
      ...(input.emitterOpts?.log ? { log: input.emitterOpts.log } : {}),
    });
  }

  // Emit SeatState code (includes legacy v1 state word via legacyAgentState); for 'done' also emit explicit done state.
  emitter.seatState({
    state: parsed.seatState,
    ...(parsed.reason ? { reason: parsed.reason } : {}),
    ...(parsed.detail ? { detail: parsed.detail } : {}),
  });
  if (parsed.agentState !== legacyAgentState(parsed.seatState)) {
    emitter.state(parsed.agentState, parsed.detail ?? `${parsed.source}: ${parsed.hookName}`);
  }
  await emitter.flush();
  return { emitted: true, parsed };
}

/** Generate Claude Code `.claude/settings.json` hook configuration forwarding Stop/Notification/PreToolUse to els. */
export function buildClaudeHookSettings(elnBin = 'eln'): {
  readonly hooks: Readonly<Record<'Stop' | 'Notification' | 'PreToolUse' | 'UserPromptSubmit', readonly { readonly hooks: readonly { readonly type: 'command'; readonly command: string }[] }[]>>;
} {
  const command = `${elnBin} els hook-state --source claude`;
  const entry = [{ hooks: [{ type: 'command' as const, command }] }] as const;
  return {
    hooks: {
      Stop: entry,
      Notification: entry,
      PreToolUse: entry,
      UserPromptSubmit: entry,
    },
  };
}

/** Generate Codex CLI `config.toml` notify argv forwarding Codex notify payloads to els. */
export function buildCodexNotifyConfig(elnBin = 'eln'): { readonly notify: readonly string[] } {
  return {
    notify: [elnBin, 'els', 'hook-state', '--source', 'codex'],
  };
}
