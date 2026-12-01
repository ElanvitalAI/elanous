// ELANOUS-MAIL-PLUGIN — Shared CLI hooks across agy, Claude Code, and codex:
//   - agy PreInvocation -> { injectSteps: [{ systemMessage }] } (delta-only)
//   - Claude Code / codex SessionStart & UserPromptSubmit -> { hookSpecificOutput: { hookEventName, additionalContext } } (delta-only)
//   - Stop (all runtimes) -> blocks with continue=true when unacked request mail remains, bounded by a repeat guard
//   - Auto-consumes informational mail (info/report/event) on injection so unconfirmed info stays 0
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MsgStore, Message } from '../msg/msg-store.js';
import { isInformationalMail, requiresExplicitAck } from './mcp-server.js';
import { verifySeatToken } from './seat-token.js';

export type MailHookRuntime = 'agy' | 'claude-code' | 'codex';

export interface MailHookState {
  readonly schema: 1;
  readonly seat: string;
  readonly lastInjectedId: number;
  readonly stopGuardKey: string;
  readonly stopGuardCount: number;
}

export interface MailHookDeps {
  readonly store: MsgStore;
  readonly stateDir: string;
  readonly seatToken: string | undefined;
  readonly seatSecret: string | undefined;
  readonly expectedSeat?: string;
  readonly maxStopRetries?: number;
}

export interface AgyPreInvocationResult {
  readonly authorized: boolean;
  readonly reason?: string;
  readonly injectedIds: readonly number[];
  readonly consumedInfoIds: readonly number[];
  readonly pendingRequestIds: readonly number[];
  readonly output: { readonly injectSteps?: readonly { readonly systemMessage: string }[] };
}

export interface PromptContextHookResult {
  readonly authorized: boolean;
  readonly reason?: string;
  readonly injectedIds: readonly number[];
  readonly consumedInfoIds: readonly number[];
  readonly pendingRequestIds: readonly number[];
  readonly output: {
    readonly hookSpecificOutput?: {
      readonly hookEventName: 'SessionStart' | 'UserPromptSubmit';
      readonly additionalContext: string;
    };
  };
}

export interface StopGuardHookResult {
  readonly authorized: boolean;
  readonly reason?: string;
  readonly decision: 'allow' | 'block';
  readonly continue?: boolean;
  readonly guardExhausted?: boolean;
  readonly pendingRequestIds: readonly number[];
  readonly message?: string;
}

function statePath(stateDir: string, seat: string): string {
  return join(stateDir, `mail-plugin-hook-${seat}.json`);
}

function readHookState(stateDir: string, seat: string): MailHookState {
  const path = statePath(stateDir, seat);
  if (!existsSync(path)) {
    return { schema: 1, seat, lastInjectedId: 0, stopGuardKey: '', stopGuardCount: 0 };
  }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<MailHookState>;
    return {
      schema: 1,
      seat,
      lastInjectedId: typeof raw.lastInjectedId === 'number' && Number.isSafeInteger(raw.lastInjectedId) ? raw.lastInjectedId : 0,
      stopGuardKey: typeof raw.stopGuardKey === 'string' ? raw.stopGuardKey : '',
      stopGuardCount: typeof raw.stopGuardCount === 'number' && Number.isSafeInteger(raw.stopGuardCount) ? raw.stopGuardCount : 0,
    };
  } catch {
    return { schema: 1, seat, lastInjectedId: 0, stopGuardKey: '', stopGuardCount: 0 };
  }
}

function writeHookState(stateDir: string, state: MailHookState): void {
  const path = statePath(stateDir, state.seat);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

function formatInjectedLines(seat: string, messages: readonly Message[], pendingRequestIds: readonly number[]): string {
  const header = `[elanous-mail seat=${seat} new=${messages.length} pending_requests=${pendingRequestIds.length}]`;
  const lines = messages.map((m) => {
    const tag = requiresExplicitAck(m) ? 'REQUEST(ack-required)' : 'INFO(auto-consumed)';
    const snippet = m.body.replace(/\s+/g, ' ').trim().slice(0, 200);
    return `- #${m.id} [${tag}] from=${m.from} kind=${m.kind ?? 'info'}: ${snippet}`;
  });
  const footer = pendingRequestIds.length > 0
    ? 'Action: call MCP mail_ack or mail_reply for every REQUEST item before stopping.'
    : 'Informational items were auto-consumed; no ack required.';
  return [header, ...lines, footer].join('\n');
}

function collectDelta(deps: MailHookDeps):
  | { readonly ok: false; readonly reason: string }
  | {
      readonly ok: true;
      readonly seat: string;
      readonly delta: readonly Message[];
      readonly consumedInfoIds: readonly number[];
      readonly pendingRequestIds: readonly number[];
    } {
  const verified = verifySeatToken({
    token: deps.seatToken,
    secret: deps.seatSecret,
    expectedSeat: deps.expectedSeat,
  });
  if (!verified.ok) return { ok: false, reason: verified.reason };

  const seat = verified.identity.seat;
  const prev = readHookState(deps.stateDir, seat);
  const unread = deps.store.list(seat, prev.lastInjectedId, 100);
  const consumedInfoIds: number[] = [];
  const pendingRequestIds: number[] = [];
  let maxSeen = prev.lastInjectedId;

  for (const msg of unread) {
    if (msg.id > maxSeen) maxSeen = msg.id;
    if (isInformationalMail(msg)) {
      deps.store.recordReceipt({
        messageId: msg.id,
        recipient: seat,
        state: 'seen',
        source: 'cli',
        evidence: 'hook:delta-inject:auto-consume',
      });
      consumedInfoIds.push(msg.id);
    } else {
      deps.store.recordReceipt({
        messageId: msg.id,
        recipient: seat,
        state: 'delivered',
        source: 'cli',
        evidence: 'hook:delta-inject',
      });
      pendingRequestIds.push(msg.id);
    }
  }

  if (maxSeen !== prev.lastInjectedId) {
    writeHookState(deps.stateDir, { ...prev, lastInjectedId: maxSeen });
  }

  return { ok: true, seat, delta: unread, consumedInfoIds, pendingRequestIds };
}

export function runAgyPreInvocationHook(deps: MailHookDeps): AgyPreInvocationResult {
  const res = collectDelta(deps);
  if (!res.ok) {
    return { authorized: false, reason: res.reason, injectedIds: [], consumedInfoIds: [], pendingRequestIds: [], output: {} };
  }
  if (res.delta.length === 0) {
    return { authorized: true, injectedIds: [], consumedInfoIds: [], pendingRequestIds: [], output: {} };
  }
  const systemMessage = formatInjectedLines(res.seat, res.delta, res.pendingRequestIds);
  return {
    authorized: true,
    injectedIds: res.delta.map((m) => m.id),
    consumedInfoIds: res.consumedInfoIds,
    pendingRequestIds: res.pendingRequestIds,
    output: { injectSteps: [{ systemMessage }] },
  };
}

export function runPromptContextHook(
  deps: MailHookDeps,
  hookEventName: 'SessionStart' | 'UserPromptSubmit',
): PromptContextHookResult {
  const res = collectDelta(deps);
  if (!res.ok) {
    return { authorized: false, reason: res.reason, injectedIds: [], consumedInfoIds: [], pendingRequestIds: [], output: {} };
  }
  if (res.delta.length === 0) {
    return { authorized: true, injectedIds: [], consumedInfoIds: [], pendingRequestIds: [], output: {} };
  }
  const additionalContext = formatInjectedLines(res.seat, res.delta, res.pendingRequestIds);
  return {
    authorized: true,
    injectedIds: res.delta.map((m) => m.id),
    consumedInfoIds: res.consumedInfoIds,
    pendingRequestIds: res.pendingRequestIds,
    output: { hookSpecificOutput: { hookEventName, additionalContext } },
  };
}

export function runStopGuardHook(deps: MailHookDeps): StopGuardHookResult {
  const verified = verifySeatToken({
    token: deps.seatToken,
    secret: deps.seatSecret,
    expectedSeat: deps.expectedSeat,
  });
  if (!verified.ok) {
    return { authorized: false, reason: verified.reason, decision: 'allow', pendingRequestIds: [] };
  }
  const seat = verified.identity.seat;
  const unread = deps.store.list(seat, 0, 100);
  const pendingRequests = unread.filter((m) => requiresExplicitAck(m));
  const pendingIds = pendingRequests.map((m) => m.id);
  const prev = readHookState(deps.stateDir, seat);

  if (pendingIds.length === 0) {
    if (prev.stopGuardCount !== 0 || prev.stopGuardKey !== '') {
      writeHookState(deps.stateDir, { ...prev, stopGuardKey: '', stopGuardCount: 0 });
    }
    return { authorized: true, decision: 'allow', pendingRequestIds: [] };
  }

  const key = pendingIds.join(',');
  const cap = deps.maxStopRetries ?? 2; // 출처: plugins/elanous-mail/hooks/hooks.json (repeat guard cap)
  const nextCount = prev.stopGuardKey === key ? prev.stopGuardCount + 1 : 1;
  if (nextCount > cap) {
    return {
      authorized: true,
      decision: 'allow',
      guardExhausted: true,
      pendingRequestIds: pendingIds,
      message: `stop guard cap (${cap}) reached for pending requests [${key}]`,
    };
  }

  writeHookState(deps.stateDir, { ...prev, stopGuardKey: key, stopGuardCount: nextCount });
  return {
    authorized: true,
    decision: 'block',
    continue: true,
    pendingRequestIds: pendingIds,
    message: `Unacked request mail remains for ${seat}: #${pendingIds.join(', #')}. Call mail_ack or mail_reply before stopping (attempt ${nextCount}/${cap}).`,
  };
}
