import { createStudioRegistry } from '../kit/studio-mcp/registry.js';
// PCH-2b (0.2.10 · security D-20261002-08) — ACP turns ask the client before
// write/shell tools run; «allow always» is remembered per session and tool.
// Goal: 내부 문서 `ASK-pwa-chat-turns-run-write-and-shell-tools-without-approval-2026-10-02`
// SCALE-S-APPROVAL — ACP tool approval decisions are recorded on the same
// journey ledger as nexus workflow approvals, so an empty-seat-state (scale
// S) world shows one approval journey shape in the PWA for both origins.
import { debug } from '../debug/log.js';
import type { AcpApprovalDecision, AcpTurnContext } from './server.js';
import { isLookOnlyCall } from './look-only-command.js';
import { canLose } from './ask-in-words.js';
import { isAcpApprovalChoice, recordAcpToolApproval } from '../nexus/api/approval-journey.js';
import { isPaidStudioTool, studioCommandPrice, studioToolCommand } from '../kit/studio-mcp/paid-policy.js';

/** Visible permission-card title: never imply an unknown price is free. */
export function acpApprovalTitle(toolName: string, args?: Record<string, unknown>): string {
  if (!isPaidStudioTool(toolName)) return toolName;
  const command = studioToolCommand(toolName)!;
  const title = createStudioRegistry().get(command)?.title.en ?? command;
  if ((command === 'gen3d' || command === 'video') && typeof args?.request_id === 'string' && args.request_id.trim()
    && !args.image_path && !args.prompt) return `${title} · No new charge`;
  const price = studioCommandPrice(command);
  return `${title} · ${price === undefined ? 'Price not known before running' : `Costs up to $${price.toFixed(2)}`}`;
}

/** PCH-2b — tools that write files or run shell commands. ACP turns (PWA·iOS·
 * remote TUI) ask the client before these run; everything else runs as before.
 * One list, here, because the daemon catalog has no read-only/mutating flag. */
const ACP_APPROVAL_TOOLS = new Set([
  'write', 'edit', 'multiedit', 'notebookedit', 'applypatch', 'apply_patch', 'patch',
  'bash', 'shell', 'runshell', 'powershell', 'exec_command',
  'ptyshellstart', 'ptyshellsend', 'webterminalinput',
  'delegate_code_agent',
]);
export function requiresAcpToolApproval(toolName: string): boolean {
  const name = toolName.startsWith('functions.') ? toolName.slice('functions.'.length) : toolName;
  // Codex app-server only sends a permission request when it wants to act.
  return isPaidStudioTool(name) || ACP_APPROVAL_TOOLS.has(name.toLowerCase()) || name.startsWith('codex ');
}

export type AcpToolDenialReason = 'away' | 'rejected' | 'cancelled' | 'timeout' | 'error';
export type AcpToolApprovalResult =
  | { allowed: true }
  | { allowed: false; reason: AcpToolDenialReason };

/** The tool result the LLM sees when a protected tool was not run. */
export function acpToolDenialResult(toolName: string, reason: AcpToolDenialReason): { error: string; code: string } {
  // The page reads the code (tool-outcome.ts): «You said no» only after a no, «No answer in time» after silence.
  const code = reason === 'rejected' ? 'approval-denied' : `approval-${reason}`;
  if (reason === 'rejected') {
    return { code, error: `${toolName}: 사람이 이 호출을 거절했다. 같은 턴에서 같은 도구를 다시 요청하지 말고, 이유를 묻거나 다른 길을 제안하라 — 실행하지 않았다 (tool not run: approval ${reason})` };
  }
  if (reason === 'away') {
    return { code, error: `${toolName}: 자동 실행이라 사람이 자리에 없어 이 단계는 하지 않았다. 다른 길로 돌아가지 말고, 무엇이 남았는지 말하라 — 실행하지 않았다 (tool not run: an Automation may only read and search)` };
  }
  if (reason === 'timeout') {
    return { code, error: `${toolName}: 사람의 답이 없었다(시한 초과) — 실행하지 않았다. 사용자에게 한 줄로 알려라 (tool not run: approval ${reason})` };
  }
  const why = reason === 'cancelled' ? '승인 요청이 취소됐다' : '승인을 받지 못했다';
  return { code, error: `${toolName}: ${why} — 실행하지 않았다 (tool not run: approval ${reason})` };
}

/** One policy per ACP server: grants are scoped to the session AND exact tool
 * name, not to a turn, connection, argument set, or other session. */
export function createAcpSessionApprovalPolicy(): {
  resolve: (
    sessionId: string,
    request: Parameters<AcpTurnContext['requestApproval']>[0],
    requestApproval: AcpTurnContext['requestApproval'],
    rejectedThisTurn?: Set<string>,
  ) => Promise<AcpToolApprovalResult>;
  clearSession: (sessionId: string) => void;
  clearGrants: (sessionId: string) => void;
} {
  const alwaysAllowed = new Map<string, Set<string>>();
  const sessionGenerations = new Map<string, number>();
  const observe = (event: 'requested' | 'decided' | 'timeout' | 'remembered' | 'look-only', sessionId: string, tool: string, outcome?: string) => {
    // Tool arguments are deliberately not logged.
    debug.log('acp.approval', event, { sessionId, tool, ...(outcome !== undefined ? { outcome } : {}) });
  };
  // Same-turn calls to one tool are asked one at a time, so a concurrent second call sees the first's denial
  // instead of opening a second sheet (round 1 should-fix).
  const turnInflight = new WeakMap<Set<string>, Map<string, Promise<void>>>();
  const decide = async (
    sessionId: string,
    request: Parameters<AcpTurnContext['requestApproval']>[0],
    requestApproval: AcpTurnContext['requestApproval'],
    rejectedThisTurn?: Set<string>,
  ): Promise<AcpToolApprovalResult> => {
      if (!request.mcpAsk && !request.plain && isLookOnlyCall(request.toolName, request.toolArgs)) {
        observe('look-only', sessionId, request.toolName);
        return { allowed: true };
      }
      if (rejectedThisTurn?.has(request.toolName)) {
        debug.log('acp.approval', 'repeat-denied', { sessionId, tool: request.toolName });
        return { allowed: false, reason: 'rejected' };
      }
      // A question in words (a key place, a change) is asked whatever was allowed «always» before, and is not remembered.
      const everyTime = isPaidStudioTool(request.toolName) || request.mcpAsk?.every === true || !!request.plain
        || canLose(request.toolName, request.toolArgs); // a delete is never «always»
      if (!everyTime && alwaysAllowed.get(sessionId)?.has(request.toolName)) {
        observe('remembered', sessionId, request.toolName, 'allow-always');
        return { allowed: true };
      }
      const generation = sessionGenerations.get(sessionId) ?? 0;
      observe('requested', sessionId, request.toolName);
      let decision: AcpApprovalDecision;
      try {
        decision = await requestApproval(request);
      } catch {
        observe('decided', sessionId, request.toolName, 'error');
        return { allowed: false, reason: 'error' };
      }
      try { recordAcpToolApproval(sessionId, request.toolName, decision); }
      catch {
        debug.log('acp.approval', 'audit-unavailable', { sessionId, tool: request.toolName }, { level: 'warn' });
        return { allowed: false, reason: 'error' };
      }
      observe(decision === 'timeout' ? 'timeout' : 'decided', sessionId, request.toolName, decision);
      if (generation !== (sessionGenerations.get(sessionId) ?? 0)) return { allowed: false, reason: 'cancelled' };
      if (decision === 'allow-always' && !everyTime) {
        let tools = alwaysAllowed.get(sessionId);
        if (!tools) {
          tools = new Set();
          alwaysAllowed.set(sessionId, tools);
        }
        tools.add(request.toolName);
        request.mcpAsk?.remember();
      }
      if (decision === 'allow-once' || decision === 'allow-always' || isAcpApprovalChoice(decision)) return { allowed: true };
      if (decision === 'deny-once' || decision === 'deny-always') rejectedThisTurn?.add(request.toolName);
      return {
        allowed: false,
        reason: decision === 'timeout' ? 'timeout' : decision === 'cancelled' ? 'cancelled' : decision === 'deny-once' || decision === 'deny-always' ? 'rejected' : 'error',
      };
  };
  return {
    async resolve(sessionId, request, requestApproval, rejectedThisTurn) {
      if (!request.mcpAsk && !request.plain && !requiresAcpToolApproval(request.toolName)) return { allowed: true }; // a question in words is always put
      if (!rejectedThisTurn) return decide(sessionId, request, requestApproval);
      let inflight = turnInflight.get(rejectedThisTurn);
      if (!inflight) {
        inflight = new Map();
        turnInflight.set(rejectedThisTurn, inflight);
      }
      const prior = inflight.get(request.toolName);
      let release!: () => void;
      const mine = new Promise<void>((done) => { release = done; });
      const chained = (prior ?? Promise.resolve()).then(() => mine);
      inflight.set(request.toolName, chained);
      try {
        if (prior) await prior;
        return await decide(sessionId, request, requestApproval, rejectedThisTurn);
      } finally {
        release();
        if (inflight.get(request.toolName) === chained) inflight.delete(request.toolName);
      }
    },
    clearGrants(sessionId) { alwaysAllowed.delete(sessionId); },
    clearSession(sessionId) {
      alwaysAllowed.delete(sessionId);
      sessionGenerations.set(sessionId, (sessionGenerations.get(sessionId) ?? 0) + 1);
    },
  };
}
