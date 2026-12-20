import { NEXT_TUI_AGENT_SEND_TYPE } from '../agent/agent-steer.js';
import { createRunShellApprovalIssuer, isRunShellApprovalCall, runShellApprovalCard, RUNSHELL_APPROVAL_RESULT, RUNSHELL_PUBLIC_KEY_ENV } from './next-runshell-approval.js';
import type { ApprovalOutcome } from '../graph-runner/approval-outcome.js';
import type { MessageSource } from '../session/index.js';
import { safeAgentSpend, safeAgentSummary, safeToolActivityTarget } from '../tui/chat/tool-activity.js';
import { parsePlanWire, type PlanWire } from '../code-edit/plan-wire.js';
import { parseProcessWaitWire, type ProcessWaitState } from '../tui/input/process-wait-wire.js';
import { isGraphProgressObservation, type GraphProgressObservation } from '../graph-runner/graph-progress-observation.js';
/** Keep one REPL child per session so background tasks and their completion queue survive turns. */
import type { NextTuiCompactDeps, NextTuiCompactOutcome } from '../tui/slash/compact.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { sessionFile, sessionRoot } from '../session/index.js';
import { NEXT_TUI_WAKEUP_IPC_ENV, isWakeupCallMessage, nextTuiWakeupTool, replyToWakeupCall } from './next-wakeup.js';
import { NEXT_TUI_SELF_EXIT_IPC_ENV, isSelfExitCallMessage, replyToSelfExitCall } from './next-self-exit.js';
import { isNextTuiSelfHealthSnapshot, type NextTuiSelfHealthSnapshot } from '../tui/chat/self-health-status.js';
import { answerNextSidetabCall, gateNextSidetabHandler, isNextSidetabCall, type NextSidetabHandler } from '../tui/sidetab/nl-tool.js';
import type { AgentDisplayEvent } from '../tui/core/agents.js';
import type { MessageBlock } from '../conv-substrate/message-block.js';
import type { MeasuredTurnUsage } from '../session/turn-usage.js';
import {
  answerShellApprovalCall,
  isShellApprovalCallMessage,
  isShellApprovalCancelMessage,
  NEXT_TUI_SHELL_APPROVAL_IPC_ENV,
  publishApprovalOf,
  type PublishApprovalCall,
  SHELL_APPROVAL_CANCEL_TYPE,
} from './next-shell-approval.js';
import { answerHarnessAskUserCall, HARNESS_ASK_USER_IPC_ENV, isHarnessAskUserCall,
  isHarnessAskUserCancel, type HarnessAskUserCall } from './next-harness-ask-user.js';
import { getSessionTierOverride } from '../model-tier/session-override.js';
import { serializeTurnPayload, shouldReleasePinForGoalLoop, shouldReleasePinAfterAnsweredTurn, type GoalCompletionVia } from './local-chat-turn-goalpin-wire.js';
import { releasePinnedGoal, resolvePinnedObjective, sessionGoalPinStore } from '../core-turn/human-goal-pin.js';
import { clearSessionProvider, configForSessionProviderTurn, getSessionProvider, sessionProviderChildEnv, setSessionProvider } from './session-provider.js';
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnElanousBun } from '../instance/spawn-elanous.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { debug } from '../debug/log.js';
import { SHELL_KILL_GRACE_MS, SHELL_SNAPSHOT_REPLY_TIMEOUT_MS } from '../tool-runtime/shell-watchdog.js';
import { CAPSULE_FRAME_PREFIX, parseCapsuleFrame } from '../turn-capsule/capsule-frame.js';
import { TURN_CANCEL_GRACE_MS, TURN_CANCEL_TYPE, type TurnCancelReason } from '../turn-capsule/turn-cancel.js';
import { emitTurnLife } from '../debug/turn-life.js';
import { terminateTree } from '../shell-primitive/terminate-tree.js';
import { registerOwnedChildPid } from '../tui/defunct-reaper.js';
import type { CapsuleEvent } from '../turn-capsule/contract.js';
import { answerMemberBoardSessionCall, isMemberBoardSessionCall, type MemberBoardSessionSource } from './next-member-board-session.js';

const STATUS_PREFIX = 'ELANOUS_TUI_BG_STATUS\t';
const capsuleListeners = new Map<string, Set<(event: CapsuleEvent) => void>>();
/** CAPSULE-DONE-WAKES-HAND — a session's chat child exited (its detached capsules die or finish into a closed pipe). */
const childExitListeners = new Map<string, Set<(exit: LocalChatChildExit) => void>>();

/** CAPSULE-DONE-WAKES-HAND — what one exiting chat child leaves behind: ONLY its own capsules still running (a newer
 *  child of the same session that started during this child's stderr drain is not touched — JUD #42260 must ②). */
export interface LocalChatChildExit {
  readonly capsuleIds: readonly string[];
}

/** Per-child bookkeeping of the capsules a child reported (progress → running · done → gone). Exported for tests. */
export function createChildCapsuleLedger() {
  const running = new Set<string>();
  return {
    accept(event: CapsuleEvent): void {
      if (event.type === 'capsule-progress') running.add(event.capsuleId);
      else running.delete(event.capsuleId);
    },
    exit(): LocalChatChildExit {
      const capsuleIds = [...running];
      running.clear();
      return { capsuleIds };
    },
  };
}
let nextSidetabHandler: NextSidetabHandler | null = null;
let nextSidetabIpcEnabled = false;
let nextRunShellCardHandler: ((command: string, callId: string) => Promise<ApprovalOutcome>) | null = null;
export function setNextRunShellCardHandler(handler: typeof nextRunShellCardHandler): void { nextRunShellCardHandler = handler; }
let nextTuiShellApprovalHandler: ((command: string, callId: string, kind: 'bash' | 'graph', windowMs?: number) => Promise<boolean | ApprovalOutcome>) | null = null;
let nextTuiShellApprovalCancelHandler: ((callId: string, reason: 'timeout' | 'turn-cancelled' | 'host-cancelled') => void) | null = null;
let nextTuiHarnessAskUserHandler: ((call: HarnessAskUserCall) => Promise<string | null>) | null = null;
let nextTuiHarnessAskUserCancelHandler: ((callId: string) => void) | null = null;
let nextMemberBoardSessionSource: MemberBoardSessionSource | null = null;

/** The Next host supplies only its existing authenticated member session. */
export function setNextMemberBoardSessionSource(source: MemberBoardSessionSource | null): void {
  nextMemberBoardSessionSource = source;
}

export function setNextSidetabHandler(handler: NextSidetabHandler | null): void {
  nextSidetabHandler = handler;
}

/** The Next TUI host enables this before any sticky REPL child is created. */
export function setNextSidetabIpcEnabled(enabled: boolean): void {
  nextSidetabIpcEnabled = enabled;
}

/** Installs the human-facing approval prompt before a sticky REPL child is created. */
let nextTuiPublishApprovalHandler: ((call: PublishApprovalCall, callId: string) => Promise<boolean>) | null = null;
/** The host's owner publish-approval screen; without one the same request falls back to the plain text confirmation. */
export function setNextTuiPublishApprovalHandler(handler: ((call: PublishApprovalCall, callId: string) => Promise<boolean>) | null): void {
  nextTuiPublishApprovalHandler = handler;
}

export function setNextTuiShellApprovalHandler(handler: ((command: string, callId: string, kind: 'bash' | 'graph', windowMs?: number) => Promise<boolean | ApprovalOutcome>) | null): void {
  nextTuiShellApprovalHandler = handler;
}

/** Closes the matching host prompt when the child times out or its turn is cancelled. */
export function setNextTuiShellApprovalCancelHandler(
  handler: ((callId: string, reason: 'timeout' | 'turn-cancelled' | 'host-cancelled') => void) | null,
): void {
  nextTuiShellApprovalCancelHandler = handler;
}

export function setNextTuiHarnessAskUserHandler(handler: ((call: HarnessAskUserCall) => Promise<string | null>) | null,
  cancel: ((callId: string) => void) | null): void {
  nextTuiHarnessAskUserHandler = handler;
  nextTuiHarnessAskUserCancelHandler = cancel;
}

interface TurnResult {
  event?: string | null;
  graphProgress?: unknown;
  turnId?: string | null;
  id?: string;
  phase?: string;
  description?: string;
  status?: string;
  sessionId?: string;
  text?: string;
  /** Origin is a display classification, not a final-answer or authentication claim. */
  source?: unknown;
  error?: string;
  provider?: string;
  model?: string | null;
  goalComplete?: boolean;
  goalStopReason?: string;
  /** SEAT-HUMAN-GOAL-PIN ④ — child 골 루프 완료 경로(via 원문): update_goal complete 만이 부모 핀 해제 선언이다. */
  goalCompletionVia?: string;
  /** The turn's plan state as the REPL child sees it (untrusted until parsePlanWire). */
  planOutcome?: unknown;
  /** Structured external runtime process-wait state (untrusted until parseProcessWaitWire). */
  processWait?: unknown;
  name?: string;
  target?: string;
  startedAtMonotonicMs?: number;
  calls?: unknown;
  requestId?: string;
  outcome?: string;
  activeTools?: unknown;
  steerIds?: unknown;
  selfHealth?: NextTuiSelfHealthSnapshot | null;
  usage?: MeasuredTurnUsage;
  block?: MessageBlock;
}

/** Accept only provider-measured fields from the matching child frame. */
export function isMeasuredTurnUsage(value: unknown): value is MeasuredTurnUsage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const usage = value as Record<string, unknown>;
  if (!Object.keys(usage).every((key) => key === 'inputTokens' || key === 'outputTokens')) return false;
  return ['inputTokens', 'outputTokens'].some((key) => usage[key] !== undefined)
    && ['inputTokens', 'outputTokens'].every((key) => {
      const count = usage[key];
      return count === undefined || (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0);
    });
}
export type LocalChatToolActivity =
  | { phase: 'start' | 'finish'; id: string; name: string; target?: string; summary?: string; spend?: string; failed?: boolean }
  | { phase: 'snapshot'; calls: Array<{ id: string; name: string; target?: string }> };
export type LocalChatPushNowResult = { requestId: string; outcome: 'ready' | 'interrupted' | 'deferred'; activeTools: string[] };
interface WaitingTurn {
  turnId: string;
  /** The user's text for this turn; side-tab calls are honoured only when it asks for one. */
  userText?: string;
  onGraphProgress?: (event: GraphProgressObservation) => void;
  onDelta?: (text: string, replace?: boolean, source?: 'assistant-text') => void;
  onStatus?: (text: string) => void;
  onAgent?: (event: AgentDisplayEvent) => void;
  onMessageBlock?: (block: MessageBlock) => void;
  onShellActivity?: (event:
    | { phase: 'start'; id: string; name: 'Bash' | 'RunShell'; startedAtMonotonicMs: number }
    | { phase: 'finish'; id: string; name: 'Bash' | 'RunShell' }
    | { phase: 'snapshot'; calls: Array<{ id: string; name: 'Bash' | 'RunShell'; startedAtMonotonicMs: number }> }
  ) => void;
  onToolActivity?: (event: LocalChatToolActivity) => void;
  onPushNowResult?: (event: LocalChatPushNowResult) => void;
  onMeasuredUsage?: (usage: MeasuredTurnUsage) => void;
  usageSeen?: boolean;
  /** A201 — Esc snapshot request still waiting for the child's reply. */
  snapshotDeadline?: ReturnType<typeof setTimeout>;
  resolve: (result: TurnResult) => void;
  reject: (error: Error) => void;
}

class LocalChatSession {
  readonly child: ReturnType<typeof Bun.spawn>;
  readonly exited: Promise<number>;
  readonly instanceRoot: string;
  /** CAPSULE-K3 — when this chat child was spawned (ms): with its pid, the owner identity the capsule ledger records. */
  readonly spawnedAt: number = Date.now();
  /** Session provider choice baked into the child env (HARNESS-CHILD-PROVIDER-PASSTHROUGH). */
  readonly providerKey: string;
  private readonly writeInput: (payload: string) => Promise<void>;
  private waiting: WaitingTurn | null = null;
  private stderrTail = '';
  /** CAPSULE-DONE-WAKES-HAND — this child's own running capsules (its exit orphans only these). */
  private readonly capsules = createChildCapsuleLedger();
  private closed = false;
  private closing: Promise<void> | null = null;
  private invalidated = false;
  private turnCount = 0;
  private readonly pendingShellApprovalIds = new Set<string>();
  private readonly pendingHarnessAskUserIds = new Set<string>();

  constructor(private readonly sessionId: string, cli: string) {
    this.instanceRoot = effectiveInstanceRoot();
    // TUI-NEXT-QUEUE-AND-WAKE: the child's ScheduleWakeup asks this process over Bun IPC — the scheduler
    // lives here because the child dies on Esc and /new. No tool registered → no IPC, env unchanged.
    const wakeupTool = nextTuiWakeupTool();
    const fastChild = fileURLToPath(new URL('./fast-repl-child.ts', import.meta.url));
    const useFastChild = cli.endsWith('/bin/elanous.mjs') && existsSync(fastChild);
    const sessionSelection = getSessionProvider(sessionId);
    const providerPassthrough = sessionProviderChildEnv(sessionSelection);
    this.providerKey = providerPassthrough.key;
    try {
      debug.log('child.provider', 'resolve', {
        mode: 'passthrough', kind: 'repl-child', sessionId,
        parentProvider: sessionSelection?.provider ?? null, parentModel: sessionSelection?.model ?? null,
        childProvider: providerPassthrough.env.ELANOUS_LLM_PROVIDER ?? process.env.ELANOUS_LLM_PROVIDER ?? null,
        childModel: providerPassthrough.env.ELANOUS_LLM_MODEL ?? process.env.ELANOUS_LLM_MODEL ?? null,
        source: sessionSelection ? 'session' : process.env.ELANOUS_LLM_PROVIDER ? 'env' : 'config',
      });
    } catch { /* observation cannot block the child */ }
    const runShellIssuer = createRunShellApprovalIssuer();
    const runShellCallerSeat = process.env.ELANOUS_TRACK;
    this.child = spawnElanousBun(
      useFastChild
        ? [sessionId, getElanousConfigDir()]
        // `--next-tui`: the structured Next TUI flag (CHAT-TOOLS-ENTRY-VIA-CORE-TURN) — the plain REPL never sets it.
        : ['--config-dir', getElanousConfigDir(), 'repl', '--session', sessionId, '--json', '--stdin-jsonl', '--next-tui'],
      {
      bin: useFastChild ? fastChild : cli,
      stateDir: this.instanceRoot,
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      env: {
        ...process.env, ...providerPassthrough.env, ELANOUS_NEXT_TUI_BG_STATUS: '1', ELANOUS_NEXT_TUI_STREAM: '1',
        ...(process.env.NODE_ENV === 'test' ? { ELANOUS_SESSION_ROOT: sessionRoot() } : {}),
        ELANOUS_NEXT_TUI_SELF_HEALTH: '1',
        ...(wakeupTool ? { [NEXT_TUI_WAKEUP_IPC_ENV]: '1' } : {}),
        ...(process.env.ELANOUS_HARNESS_ROLE?.trim() ? {} : { [NEXT_TUI_SELF_EXIT_IPC_ENV]: '1' }),
        // The Next TUI explicitly enables this before child startup. The
        // callback itself stays live so a child created before handler wiring
        // can still serve the host once it is installed.
        ELANOUS_NEXT_TUI_SIDETAB_IPC: nextSidetabIpcEnabled ? '1' : '0',
        // The child may be created before the UI callback is installed. Always
        // enable the approval boundary; an absent parent handler answers deny.
        [NEXT_TUI_SHELL_APPROVAL_IPC_ENV]: '1',
        [RUNSHELL_PUBLIC_KEY_ENV]: runShellIssuer.publicKey,
        [HARNESS_ASK_USER_IPC_ENV]: '1',
      },
      ipc: (message: unknown, child: { send(message: unknown): unknown }) => {
          if (isMemberBoardSessionCall(message)) {
            try { child.send(answerMemberBoardSessionCall(nextMemberBoardSessionSource, message)); }
            catch { /* the child exited before the reply */ }
          } else if (wakeupTool && isWakeupCallMessage(message)) {
            // TURN-FIELD-BUG-1: every path answers (throw · rejection · slow handler → error reply within the cap).
            void replyToWakeupCall(wakeupTool, message, (reply) => child.send(reply));
          } else if (isSelfExitCallMessage(message)) {
            // SEAT-SELF-EXIT-TOOL: verify HANDOFF closing line + authority and arm the parent TUI seat-stop door.
            void replyToSelfExitCall(message, (reply) => child.send(reply));
          } else if (isNextSidetabCall(message)) {
            const handler = nextSidetabHandler ?? (async () => ({ error: 'Next TUI sidetab handler is not ready' }));
            // TUI-NO-UNREQUESTED-SIDETAB: the model may not open side tabs the user never asked for.
            void answerNextSidetabCall(gateNextSidetabHandler(handler, this.waiting?.userText), message).then((reply) => {
              try { child.send(reply); } catch { /* the child exited mid-call; its dispatch times out */ }
            });
          } else if (isShellApprovalCancelMessage(message)) {
            this.pendingShellApprovalIds.delete(message.callId);
            try { nextTuiShellApprovalCancelHandler?.(message.callId, message.reason); }
            catch { /* cancellation bookkeeping cannot break the child */ }
          } else if (isHarnessAskUserCancel(message) && message.sessionId === this.sessionId) {
            this.pendingHarnessAskUserIds.delete(message.callId);
            nextTuiHarnessAskUserCancelHandler?.(message.callId);
          } else if (isHarnessAskUserCall(message) && message.sessionId === this.sessionId) {
            this.pendingHarnessAskUserIds.add(message.callId);
            void answerHarnessAskUserCall(nextTuiHarnessAskUserHandler, message).then(reply => {
              this.pendingHarnessAskUserIds.delete(message.callId);
              try { child.send(reply); } catch { /* child exited during interview */ }
            });
          } else if (isRunShellApprovalCall(message)) {
            // Never route RunShell cards through the seat's automatic/mail approver.
            if (!runShellCallerSeat || message.request.callerSeat !== runShellCallerSeat
              || message.request.sessionId !== this.sessionId || !this.waiting || this.pendingShellApprovalIds.has(message.callId)) {
              try { child.send({ type: RUNSHELL_APPROVAL_RESULT, callId: message.callId, approval: null }); } catch { /* exited */ }
              return;
            }
            this.pendingShellApprovalIds.add(message.callId);
            const turn = this.waiting;
            const request = { ...message.request, argv: [...message.request.argv] };
            const handler = nextRunShellCardHandler;
            void (async () => {
              let approved = false;
              try { approved = (await handler?.(runShellApprovalCard(request), message.callId))?.approved === true; } catch { /* deny */ }
              // Cancellation, turn completion and shutdown revoke a pending prompt before issuance.
              if (!this.pendingShellApprovalIds.delete(message.callId) || this.closed || this.waiting !== turn) return;
              try { child.send({ type: RUNSHELL_APPROVAL_RESULT, callId: message.callId,
                approval: approved ? runShellIssuer.issue(request) : null }); } catch { /* exited */ }
            })();
          } else if (isShellApprovalCallMessage(message)) {
            this.pendingShellApprovalIds.add(message.callId);
            const publish = publishApprovalOf(message);
            void answerShellApprovalCall(publish && nextTuiPublishApprovalHandler
              ? (_command, callId) => nextTuiPublishApprovalHandler!(publish, callId)
              : nextTuiShellApprovalHandler
                ? (command, callId) => nextTuiShellApprovalHandler!(command, callId, message.kind === 'graph' ? 'graph' : 'bash', message.windowMs)
                : null, message).then((reply) => {
              this.pendingShellApprovalIds.delete(message.callId);
              try { child.send(reply); } catch { /* the child exited mid-approval; its request times out */ }
            });
          }
      },
    });
    const input = this.child.stdin;
    const output = this.child.stdout;
    const errors = this.child.stderr;
    if (!input || typeof input === 'number' || !output || typeof output === 'number'
      || !errors || typeof errors === 'number') throw new Error('REPL pipe unavailable');
    this.writeInput = async (payload) => { input.write(payload); await input.flush(); };
    const releaseOwnedChild = registerOwnedChildPid(this.child.pid);
    this.exited = this.child.exited.finally(releaseOwnedChild);
    let stdoutClosedWhileAlive = false;
    let stderrReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const stderrDrained = this.readLines(errors, (line) => {
      if (line.startsWith(CAPSULE_FRAME_PREFIX)) {
        // CAPSULE-B1 — read for the whole session (idle too): a finished capsule can knock without a turn running.
        const event = parseCapsuleFrame(line.slice(CAPSULE_FRAME_PREFIX.length), sessionId);
        if (event?.type === 'capsule-done') {
          emitTurnLife('turn-life:capsule-done-received', { sessionId, capsuleId: event.capsuleId, kind: event.kind,
            status: event.status, listeners: capsuleListeners.get(sessionId)?.size ?? 0 });
        }
        if (event) this.capsules.accept(event);
        if (event) for (const listener of capsuleListeners.get(sessionId) ?? []) {
          try { listener(event); } catch { /* capsule observers cannot break the child */ }
        }
      } else if (line.startsWith(STATUS_PREFIX)) {
        for (const listener of statusListeners.get(sessionId) ?? []) {
          try { listener(line.slice(STATUS_PREFIX.length)); } catch { /* status observers cannot break the turn */ }
        }
      } else if (line.trim()) {
        this.stderrTail = line.trim();
      }
    }, undefined, (reader) => { stderrReader = reader; });
    const drainStderrAfterExit = async (): Promise<void> => {
      // A grandchild can inherit stderr after the REPL has exited. Preserve
      // buffered guidance, but never make a turn wait for that grandchild.
      const drained = await Promise.race([
        stderrDrained.then(() => true),
        Bun.sleep(100).then(() => false), // Source: #36702 — bounded post-exit stderr drain.
      ]);
      if (!drained) void stderrReader?.cancel().catch(() => { /* inherited pipe may already be gone */ });
    };
    void this.readLines(output, (line) => {
      if (!line.trim()) return;
      let result: TurnResult;
      try { result = JSON.parse(line) as TurnResult; }
      catch { this.fail(new Error(`invalid REPL JSONL response: ${line.slice(0, 160)}`)); return; }
      if (result.event === 'self-health') {
        const waiting = this.waiting;
        if (!waiting || result.turnId !== waiting.turnId || result.sessionId !== this.sessionId
          || !isNextTuiSelfHealthSnapshot(result.selfHealth) || result.selfHealth.sessionId !== this.sessionId) return;
        const snapshot = Object.freeze(result.selfHealth);
        for (const listener of selfHealthListeners.get(this.sessionId) ?? []) {
          try { listener(snapshot); } catch { /* status observers cannot break the turn */ }
        }
        return;
      }
      const waiting = this.waiting;
      if (!waiting) return;
      if ('turnId' in result && result.turnId !== waiting.turnId) return;
      if (result.event === 'usage-complete') {
        if (waiting.usageSeen || result.turnId !== waiting.turnId || result.sessionId !== this.sessionId || !isMeasuredTurnUsage(result.usage)) return;
        waiting.usageSeen = true;
        try { waiting.onMeasuredUsage?.(result.usage); } catch { /* display cannot break the turn */ }
        return;
      }
      if (result.event === 'delta') {
        if (result.turnId !== waiting.turnId) return;
        if (typeof result.text === 'string') {
          try { waiting.onDelta?.(result.text, undefined, result.source === 'assistant-text' ? 'assistant-text' : undefined); } catch { /* renderer cannot break the turn */ }
        }
        return;
      }
      if (result.event === 'replace') {
        if (result.turnId === waiting.turnId && typeof result.text === 'string') {
          try { waiting.onDelta?.(result.text, true); } catch { /* renderer cannot break the turn */ }
        }
        return;
      }
      if (result.event === 'status') {
        if (result.turnId === waiting.turnId && typeof result.text === 'string') {
          try { waiting.onStatus?.(result.text); } catch { /* renderer cannot break the turn */ }
        }
        return;
      }
      if (result.event === 'graph-progress') {
        if (result.turnId !== waiting.turnId || !isGraphProgressObservation(result.graphProgress)) return;
        try { waiting.onGraphProgress?.(result.graphProgress); } catch { /* display cannot break the turn */ }
        return;
      }
      if (result.event === 'agent') {
        if (result.turnId !== waiting.turnId || typeof result.id !== 'string' || !result.id) return;
        const event: AgentDisplayEvent | null = result.phase === 'start'
          ? { phase: 'start', id: result.id, ...(typeof result.description === 'string' ? { description: result.description } : {}) }
          : result.phase === 'finish' && (result.status === 'done' || result.status === 'failed' || result.status === 'background')
            ? { phase: 'finish', id: result.id, status: result.status }
            : null;
        if (event) try { waiting.onAgent?.(event); } catch { /* display cannot break the turn */ }
        return;
      }
      if (result.event === 'message-block') {
        if (result.turnId !== waiting.turnId || !result.block || typeof result.block.id !== 'string') return;
        try { waiting.onMessageBlock?.(result.block); } catch { /* renderer cannot break the turn */ }
        return;
      }
      if (result.event === 'shell-activity') {
        if (result.turnId !== waiting.turnId
          || (result.phase !== 'start' && result.phase !== 'finish' && result.phase !== 'snapshot')) return;
        if (result.phase === 'snapshot') {
          if (!Array.isArray(result.calls)) return;
          if (waiting.snapshotDeadline) { clearTimeout(waiting.snapshotDeadline); waiting.snapshotDeadline = undefined; }
          const calls = result.calls.filter((call): call is { id: string; name: 'Bash' | 'RunShell'; startedAtMonotonicMs: number } =>
            call !== null && typeof call === 'object' && typeof (call as { id?: unknown }).id === 'string'
            && ((call as { name?: unknown }).name === 'Bash' || (call as { name?: unknown }).name === 'RunShell')
            && typeof (call as { startedAtMonotonicMs?: unknown }).startedAtMonotonicMs === 'number'
            && Number.isFinite((call as { startedAtMonotonicMs: number }).startedAtMonotonicMs));
          try { waiting.onShellActivity?.({ phase: 'snapshot', calls }); }
          catch { /* cancellation bookkeeping cannot break a turn */ }
          return;
        }
        if (typeof result.id !== 'string' || (result.name !== 'Bash' && result.name !== 'RunShell')) return;
        if (result.phase === 'start') {
          if (typeof result.startedAtMonotonicMs !== 'number' || !Number.isFinite(result.startedAtMonotonicMs)) return;
          try { waiting.onShellActivity?.({ phase: 'start', id: result.id, name: result.name, startedAtMonotonicMs: result.startedAtMonotonicMs }); }
          catch { /* cancellation bookkeeping cannot break a turn */ }
          return;
        }
        try { waiting.onShellActivity?.({ phase: 'finish', id: result.id, name: result.name }); }
        catch { /* cancellation bookkeeping cannot break a turn */ }
        return;
      }
      if (result.event === 'tool-activity') {
        if (result.turnId !== waiting.turnId) return;
        if (result.phase === 'snapshot') {
          if (!Array.isArray(result.calls)) return;
          const calls = result.calls.filter((call): call is { id: string; name: string } =>
            call !== null && typeof call === 'object' && typeof (call as { id?: unknown }).id === 'string'
            && typeof (call as { name?: unknown }).name === 'string');
          try { waiting.onToolActivity?.({ phase: 'snapshot', calls: calls.map(call => ({ ...call,
            target: safeToolActivityTarget(call.name, (call as { target?: unknown }).target) })) }); } catch { /* observer cannot break a turn */ }
        } else if ((result.phase === 'start' || result.phase === 'finish')
          && typeof result.id === 'string' && typeof result.name === 'string') {
          const summary = result.phase === 'finish' && result.name === 'Agent' ? safeAgentSummary((result as { summary?: unknown }).summary) : undefined;
          const spend = result.phase === 'finish' && result.name === 'Agent' ? safeAgentSpend((result as { spend?: unknown }).spend) : undefined;
          try { waiting.onToolActivity?.({ phase: result.phase, id: result.id, name: result.name,
            target: safeToolActivityTarget(result.name, result.target), ...(summary ? { summary } : {}), ...(spend ? { spend } : {}),
            ...(result.phase === 'finish' && (result as { failed?: unknown }).failed === true ? { failed: true } : {}) }); }
          catch { /* observer cannot break a turn */ }
        }
        return;
      }
      if (result.event === 'steer-applied') {
        if (result.turnId !== waiting.turnId || !Array.isArray(result.steerIds)
          || !result.steerIds.every((steerId) => typeof steerId === 'string')) return;
        for (const listener of steerAppliedListeners.get(this.sessionId) ?? []) {
          try { listener(result.steerIds as string[]); } catch { /* observers cannot break a turn */ }
        }
        return;
      }
      if (result.event === 'push-now-result') {
        if (result.turnId !== waiting.turnId || typeof result.requestId !== 'string'
          || (result.outcome !== 'ready' && result.outcome !== 'interrupted' && result.outcome !== 'deferred')
          || !Array.isArray(result.activeTools) || !result.activeTools.every((name) => typeof name === 'string')) return;
        try { waiting.onPushNowResult?.({ requestId: result.requestId, outcome: result.outcome, activeTools: result.activeTools as string[] }); }
        catch { /* observer cannot break a turn */ }
        return;
      }
      // Future side-channel events cannot complete a turn. Legacy final
      // frames have no event; typed final frames use event=result.
      if ('event' in result && result.event !== 'result') return;
      try { debug.log('tui.local-chat', 'result-frame-accepted', { sessionId: this.sessionId, turnId: waiting.turnId, event: result.event ?? 'legacy' }); }
      catch { /* observation cannot break an accepted turn */ }
      this.waiting = null;
      waiting.resolve(result);
    }, () => {
      // An onboarding refusal exits before the first JSONL frame. stdout can
      // close before its actionable stderr line is delivered to this reader.
      // Reap a child that closed stdout but stayed alive, then use drained stderr.
      void (async () => {
        await Promise.race([this.exited, Bun.sleep(50)]);
        if (!this.closed) {
          stdoutClosedWhileAlive = true;
          try { this.child.kill(); } catch { /* already exited */ }
        }
        await this.exited;
        await drainStderrAfterExit();
        this.fail(new Error(this.stderrTail || 'REPL stdout closed'));
        void this.close();
      })();
    });
    void this.exited.then(async (code) => {
      this.closed = true;
      this.invalidate();
      if (sessions.get(sessionId) === this) sessions.delete(sessionId);
      await drainStderrAfterExit();
      // CAPSULE-DONE-WAKES-HAND — after the last frame this child could still deliver (bounded drain above). The notice
      // names THIS child's capsules only: a replacement child spawned meanwhile keeps its own (JUD #42260 must ②).
      const exit = this.capsules.exit();
      for (const listener of childExitListeners.get(sessionId) ?? []) {
        try { listener(exit); } catch { /* exit observers cannot break teardown */ }
      }
      this.fail(new Error(this.stderrTail || (stdoutClosedWhileAlive ? 'REPL stdout closed' : `chat exit ${code}`)));
    });
  }

  private async readLines(
    stream: ReadableStream<Uint8Array>, receive: (line: string) => void, onEnd?: () => void,
    onReader?: (reader: ReadableStreamDefaultReader<Uint8Array>) => void,
  ): Promise<void> {
    const reader = stream.getReader();
    onReader?.(reader);
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          receive(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
        }
      }
      buffer += decoder.decode();
      if (buffer) receive(buffer);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    } finally {
      reader.releaseLock();
      onEnd?.();
    }
  }

  private fail(error: Error): void {
    const waiting = this.waiting;
    this.waiting = null;
    waiting?.reject(error);
  }

  private invalidate(): void {
    if (this.invalidated) return;
    this.invalidated = true;
    for (const listener of statusListeners.get(this.sessionId) ?? []) {
      try { listener(null); } catch { /* status observers cannot break teardown */ }
    }
    for (const listener of selfHealthListeners.get(this.sessionId) ?? []) {
      try { listener(null); } catch { /* status observers cannot break teardown */ }
    }
  }

  async turn(prompt: string, writePrompt?: (payload: string) => Promise<void>, onDelta?: (text: string, replace?: boolean, source?: 'assistant-text') => void, attachments: readonly string[] = [], onStatus?: (text: string) => void, onAgent?: (event: AgentDisplayEvent) => void, onMessageBlock?: (block: MessageBlock) => void, onShellActivity?: WaitingTurn['onShellActivity'], onToolActivity?: WaitingTurn['onToolActivity'], onPushNowResult?: WaitingTurn['onPushNowResult'], onMeasuredUsage?: WaitingTurn['onMeasuredUsage'], onGraphProgress?: WaitingTurn['onGraphProgress'], from?: MessageSource, onPromptWritten?: () => void, workReferences?: readonly import('../core-turn/seat-owner-check.js').WorkReference[]): Promise<TurnResult> {
    if (this.closed) throw new Error('REPL child exited');
    if (this.waiting) throw new Error('REPL turn already running');
    const turnId = `tui-${++this.turnCount}`;
    const modelTier = getSessionTierOverride(this.sessionId)?.llm;
    const providerSelection = getSessionProvider(this.sessionId);
    // SEAT-HUMAN-GOAL-PIN ① 단일 소싱(JUD-B #131273): payload 직렬화는 serializeTurnPayload 하나로만 —
    // 이중 구현은 순수 모듈 시험과 실경로가 어긋나는 «죽은 수출»을 만든다. from 포함 규칙은 모듈 참조.
    // ④ 부모(TUI) 소유 핀(GOAL-PIN-2 · OP #128939): 사람 줄을 이 프로세스 저장소에 쓴다(상태줄
    // pinnedGoalOf 가 읽는 싱글턴). 사람 줄이 아닌 턴엔 살아 있는 핀을 payload 로 child 에 넘겨
    // child 교체/재기동 뒤 복구한다. 판별은 모듈 계약 그대로(구조화 출처 · fail-closed).
    const goalPin = resolvePinnedObjective({ sessionId: this.sessionId, from, turnText: prompt }, sessionGoalPinStore());
    const payload = serializeTurnPayload({ prompt, id: turnId, ...(modelTier ? { modelTier } : {}),
      ...(providerSelection ? { sessionProvider: providerSelection } : {}),
      ...(attachments.length ? { attachments } : {}), from,
      ...(workReferences ? { workReferences } : {}),
      ...(goalPin.noticeTurn && goalPin.objective !== undefined ? { parentPinnedGoal: goalPin.objective } : {}) }) + '\n';
    const response = new Promise<TurnResult>((resolve, reject) => { this.waiting = { turnId, userText: prompt, onDelta, onStatus, onAgent, onMessageBlock, onShellActivity, onToolActivity, onPushNowResult, onMeasuredUsage, onGraphProgress, resolve, reject }; });
    try {
      if (writePrompt) await writePrompt(payload);
      else await this.writeInput(payload);
      try { onPromptWritten?.(); } catch { /* observer cannot fail a written turn */ }
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
    return response;
  }

  async close(passiveExit = false): Promise<void> {
    if (!this.closing) {
      this.closing = (async () => {
        if (!this.closed) {
          this.closed = true;
          this.invalidate();
          for (const callId of this.pendingShellApprovalIds) {
            try {
              this.child.send({ type: SHELL_APPROVAL_CANCEL_TYPE, callId, reason: 'turn-cancelled' });
              nextTuiShellApprovalCancelHandler?.(callId, 'turn-cancelled');
            } catch { /* the child may already be exiting */ }
          }
          this.pendingShellApprovalIds.clear();
          for (const callId of this.pendingHarnessAskUserIds) nextTuiHarnessAskUserCancelHandler?.(callId);
          this.pendingHarnessAskUserIds.clear();
          // A201 — a wedged child (blocked loop or a SIGTERM handler that never runs) must not
          // hold «응답 취소 중» forever: shared terminateTree = SIGTERM, then SIGKILL on this exact
          // child pid (not a group — the REPL child is not detached) after the grace (KILL-TREE-ONE).
          const terminating = terminateTree(this.child as unknown as Parameters<typeof terminateTree>[0],
            { group: false, descendants: passiveExit, graceMs: SHELL_KILL_GRACE_MS });
          if (passiveExit) await terminating;
        }
        await this.exited;
      })();
    }
    await this.closing;
  }

  requestShellActivitySnapshot(): boolean {
    if (this.closed || !this.waiting) return false;
    const waiting = this.waiting;
    try { this.child.send({ type: 'elanous.next-tui.shell-snapshot', turnId: waiting.turnId }); }
    catch { return false; }
    // A201 — the 63-minute «셸 실행 상태 확인 중 · Esc» stall: the child never answered and Esc was
    // swallowed while the request stayed pending. Bound the wait; a silent child counts as stalled,
    // so hand the host an empty snapshot and its Esc path cancels the turn (and closes this child).
    if (waiting.snapshotDeadline) clearTimeout(waiting.snapshotDeadline);
    waiting.snapshotDeadline = setTimeout(() => {
      waiting.snapshotDeadline = undefined;
      if (this.waiting !== waiting) return;
      try {
        debug.log('tool.watchdog', 'snapshot-timeout', { sessionId: this.sessionId, turnId: waiting.turnId,
          limitMs: SHELL_SNAPSHOT_REPLY_TIMEOUT_MS, pid: this.child.pid ?? null });
      } catch { /* observation cannot block cancellation */ }
      try { waiting.onStatus?.(`셸 상태 응답 없음 — ${Math.round(SHELL_SNAPSHOT_REPLY_TIMEOUT_MS / 1000)}초 → 중단`); }
      catch { /* display cannot block cancellation */ }
      try { waiting.onShellActivity?.({ phase: 'snapshot', calls: [] }); }
      catch { /* cancellation bookkeeping cannot break a turn */ }
    }, SHELL_SNAPSHOT_REPLY_TIMEOUT_MS);
    waiting.snapshotDeadline.unref?.();
    return true;
  }
  requestPushNow(requestId: string): boolean {
    if (this.closed || !this.waiting) return false;
    try { this.child.send({ type: 'elanous.next-tui.push-now', turnId: this.waiting.turnId, requestId }); return true; }
    catch { return false; }
  }
  commitPushNow(requestId: string): boolean {
    if (this.closed || !this.waiting) return false;
    try { this.child.send({ type: 'elanous.next-tui.push-now-commit', turnId: this.waiting.turnId, requestId }); return true; }
    catch { return false; }
  }
  /** A200 — hand input typed during this turn to the child; it joins the next model request. */
  requestSteer(steerId: string, text: string, urgent = false, seatMail?: { msgId: number; from: string; intent?: string | null; crownDirective?: string | null; originKind?: string | null; viaLedger?: boolean },
    attachments: readonly { path: string; token?: string }[] = []): boolean {
    if (this.closed || !this.waiting) return false;
    // IMAGE-IN-STEER-FU — attachment paths travel with the steer; the child reads the bytes into image parts.
    try { this.child.send({ type: 'elanous.next-tui.steer', turnId: this.waiting.turnId, steerId, text, urgent, ...(seatMail ? { seatMail } : {}),
      ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ path: a.path, ...(a.token ? { token: a.token } : {}) })) } : {}) }); return true; }
    catch { return false; }
  }
  retractSteer(steerIds: readonly string[]): boolean {
    if (this.closed || !this.waiting || steerIds.length === 0) return false;
    try { this.child.send({ type: 'elanous.next-tui.steer-retract', turnId: this.waiting.turnId, steerIds: [...steerIds] }); return true; }
    catch { return false; }
  }
  /** CAPSULE-B2 — cancel the running turn over IPC; the child (and the capsules it hosts) keeps living.
   *  Pending approvals of this turn are withdrawn as close() does. False = nothing sent (caller falls back to close). */
  cancelTurn(reason?: TurnCancelReason): boolean {
    if (this.closed || !this.waiting) return false;
    try { this.child.send({ type: TURN_CANCEL_TYPE, sessionId: this.sessionId, turnId: this.waiting.turnId, ...(reason ? { reason } : {}) }); }
    catch { return false; }
    for (const callId of this.pendingShellApprovalIds) {
      try {
        this.child.send({ type: SHELL_APPROVAL_CANCEL_TYPE, callId, reason: 'turn-cancelled' });
        nextTuiShellApprovalCancelHandler?.(callId, 'turn-cancelled');
      } catch { /* the child may be exiting; the fallback close covers it */ }
    }
    const approvalsWithdrawn = this.pendingShellApprovalIds.size + this.pendingHarnessAskUserIds.size;
    this.pendingShellApprovalIds.clear();
    for (const callId of this.pendingHarnessAskUserIds) nextTuiHarnessAskUserCancelHandler?.(callId);
    this.pendingHarnessAskUserIds.clear();
    emitTurnLife('turn-life:turn-cancel-sent', { sessionId: this.sessionId, turnId: this.waiting.turnId, approvalsWithdrawn });
    return true;
  }

  requestAgentSend(to: string, body: string): boolean {
    if (this.closed) return false;
    try { this.child.send({ type: NEXT_TUI_AGENT_SEND_TYPE, sessionId: this.sessionId, to, body }); return true; }
    catch { return false; }
  }

  requestTaskStop(taskId: string): boolean {
    if (this.closed) return false;
    try { this.child.send({ type: 'elanous.next-tui.task-stop', sessionId: this.sessionId, taskId }); return true; }
    catch { return false; }
  }
}

/** MODEL-BY-DIFFICULTY: a seat directive newer than the last applied (this session) becomes the session's provider
 *  selection — the in-session switch `/provider use` makes; same tab, no relaunch. Seat = ELANOUS_TRACK. */
const seatModelAppliedAt = new Map<string, string>();
export function applySeatModelForSession(sessionId: string, seat = process.env.ELANOUS_TRACK?.trim()): void {
  if (!seat) return;
  try {
    const { applySeatModelDirective } = require('../seat/model-by-difficulty.js') as typeof import('../seat/model-by-difficulty.js');
    const d = applySeatModelDirective({ root: effectiveInstanceRoot(), seat, sessionId, lastAppliedAt: seatModelAppliedAt.get(sessionId) ?? null,
      select: (id, sel) => setSessionProvider(id, sel as Parameters<typeof setSessionProvider>[1]),
      // the directive was removed (no acceptable model) → back to the seat's own default model, once
      clear: (id) => { clearSessionProvider(id); seatModelAppliedAt.delete(id); debug.log('seat', 'seat.model-cleared', { seat, sessionId: id }); } });
    if (d) {
      seatModelAppliedAt.set(sessionId, d.at);
      debug.log('seat', 'seat.model-applied', { seat, sessionId, cell: d.cell, tier: d.tier, model: `${d.provider}/${d.model}` });
    }
  } catch { /* routing never blocks a turn */ }
}

const sessions = new Map<string, LocalChatSession>();
/** Model the child last answered with, per session — sizes the next pre-turn compaction check. */
const lastModels = new Map<string, string>();

export function localChatModel(sessionId: string): string | null {
  return lastModels.get(sessionId) ?? null;
}

/** TUI-NEXT-COMPACT — pre-turn auto compaction hook (deps are test seams; production passes none). */
export interface LocalChatTurnCompact {
  readonly deps?: NextTuiCompactDeps;
  readonly onCompact?: (outcome: NextTuiCompactOutcome) => void;
  readonly onMessageBlock?: (block: MessageBlock) => void;
  readonly onMeasuredUsage?: (usage: MeasuredTurnUsage) => void;
}
const statusListeners = new Map<string, Set<(json: string | null) => void>>();
const steerAppliedListeners = new Map<string, Set<(steerIds: string[]) => void>>();

/** A200 — the child drained these steer ids into a model request (one screen line «조향 반영»). */
export function onLocalChatSteerApplied(sessionId: string, listener: (steerIds: string[]) => void): () => void {
  const listeners = steerAppliedListeners.get(sessionId) ?? new Set();
  listeners.add(listener);
  steerAppliedListeners.set(sessionId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) steerAppliedListeners.delete(sessionId);
  };
}
const selfHealthListeners = new Map<string, Set<(snapshot: NextTuiSelfHealthSnapshot | null) => void>>();

export function onLocalChatBackgroundStatus(sessionId: string, listener: (json: string | null) => void): () => void {
  const listeners = statusListeners.get(sessionId) ?? new Set();
  listeners.add(listener);
  statusListeners.set(sessionId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) statusListeners.delete(sessionId);
  };
}

/** CAPSULE-B1 — `capsule-done` / `capsule-progress` frames of this session's chat child. */
export function onLocalChatCapsuleEvent(sessionId: string, listener: (event: CapsuleEvent) => void): () => void {
  const listeners = capsuleListeners.get(sessionId) ?? new Set();
  listeners.add(listener);
  capsuleListeners.set(sessionId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) capsuleListeners.delete(sessionId);
  };
}

/** CAPSULE-DONE-WAKES-HAND — this session's chat child exited (after its stderr drain). Returns the unsubscribe. */
export function onLocalChatChildExit(sessionId: string, listener: (exit: LocalChatChildExit) => void): () => void {
  const listeners = childExitListeners.get(sessionId) ?? new Set();
  listeners.add(listener);
  childExitListeners.set(sessionId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) childExitListeners.delete(sessionId);
  };
}

export function onLocalChatSelfHealthStatus(sessionId: string, listener: (snapshot: NextTuiSelfHealthSnapshot | null) => void): () => void {
  const listeners = selfHealthListeners.get(sessionId) ?? new Set();
  listeners.add(listener);
  selfHealthListeners.set(sessionId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) selfHealthListeners.delete(sessionId);
  };
}

/**
 * NEXT-TUI-DIFF-RENDER (2/2): start the sticky chat child right after the first paint, while the
 * person reads and types, so its bootstrap is not paid after the first Enter. runLocalChatTurn
 * reuses it, or closes and replaces it when the universe or session provider changed meanwhile.
 */
export function warmLocalChatSession(sessionId: string, cli = process.argv[1]): boolean {
  if (!sessionId || !cli || sessions.has(sessionId)) return false;
  try {
    sessions.set(sessionId, new LocalChatSession(sessionId, cli));
    debug.log('tui.next', 'child-prewarm', { sessionId });
    return true;
  } catch (error) {
    // A failed warm-up leaves the normal first-turn spawn path in place.
    debug.log('tui.next', 'child-prewarm-failed', { sessionId, error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

export async function closeLocalChatSession(sessionId: string): Promise<void> {
  const session = sessions.get(sessionId);
  sessions.delete(sessionId);
  lastModels.delete(sessionId);
  // The selection belongs to the TUI session, so a REPL child restart keeps it.
  await session?.close();
}

/** ELN-DEFUNCT-REAP — close and reap every sticky REPL child held by this TUI before exit or execve. */
export async function closeAllLocalChatSessions(passiveExit = false): Promise<void> {
  const entries = [...sessions.entries()];
  sessions.clear();
  for (const [sessionId] of entries) lastModels.delete(sessionId);
  await Promise.allSettled(entries.map(([, session]) => session.close(passiveExit)));
}

export function requestLocalChatShellActivitySnapshot(sessionId: string): boolean {
  return sessions.get(sessionId)?.requestShellActivitySnapshot() ?? false;
}
export function requestLocalChatPushNow(sessionId: string, requestId: string): boolean {
  return sessions.get(sessionId)?.requestPushNow(requestId) ?? false;
}
export function commitLocalChatPushNow(sessionId: string, requestId: string): boolean {
  return sessions.get(sessionId)?.commitPushNow(requestId) ?? false;
}
export function requestLocalChatSteer(sessionId: string, steerId: string, text: string, urgent = false,
  seatMail?: { msgId: number; from: string; intent?: string | null; crownDirective?: string | null; originKind?: string | null; viaLedger?: boolean },
  attachments: readonly { path: string; token?: string }[] = []): boolean {
  return sessions.get(sessionId)?.requestSteer(steerId, text, urgent, seatMail, attachments) ?? false;
}
export function retractLocalChatSteer(sessionId: string, steerIds: readonly string[]): boolean {
  return sessions.get(sessionId)?.retractSteer(steerIds) ?? false;
}
/** CAPSULE-K3 — the live chat child that hosts this session's capsules ({pid, startedAt}), or null. The capsule
 *  ledger records it as each capsule's owner; at boot a dead owner (pid gone or restarted) means «interrupted». */
export function localChatChildOwner(sessionId: string): { pid: number; startedAt: number } | null {
  const session = sessions.get(sessionId);
  const pid = session?.child.pid;
  return session && typeof pid === 'number' && pid > 0 ? { pid, startedAt: session.spawnedAt } : null;
}
/** AGENT-STEER — the person's `/agent <name> <text>` to this session's REPL child. */
export function requestLocalChatAgentSend(sessionId: string, to: string, body: string): boolean {
  return sessions.get(sessionId)?.requestAgentSend(to, body) ?? false;
}
export function requestLocalChatTaskStop(sessionId: string, taskId: string): boolean {
  return sessions.get(sessionId)?.requestTaskStop(taskId) ?? false;
}

/** Run one turn while retaining the child for the next turn.
 *
 * DEMO-ONBOARD-EN-COPY — a failed turn under provider `auto` with no usable route at all (no login, no key, no local
 * server) is reported as `llm-unset`, so the first chat on a new machine names the next step instead of a bare
 * failure. Only the failure is re-labelled: a successful turn never consults the selector, and a judge that throws
 * keeps the original error. */
export async function runLocalChatTurn(
  ...args: Parameters<typeof runLocalChatTurnOnce>
): ReturnType<typeof runLocalChatTurnOnce> {
  try { return await runLocalChatTurnOnce(...args); }
  catch (error) {
    const [sessionId, , signal] = args;
    throw await classifyLocalTurnFailure(error, signal, async () => {
      const cfg = (await import('../user-config.js')).getUserConfig();
      const provider = getSessionProvider(sessionId)?.provider ?? cfg.llm.provider;
      const { decideProviderForConfig } = await import('../llm.js');
      return { provider, hasRoute: () => decideProviderForConfig(cfg).provider !== 'auto' };
    });
  }
}

/** The error a failed local turn reports: `llm-unset` only when `auto` has no route at all; otherwise — and whenever
 *  judging itself fails (config read, import, selector) — the original error, unchanged. */
export async function classifyLocalTurnFailure(
  error: unknown,
  signal: AbortSignal,
  judge: () => Promise<{ provider: string | undefined; hasRoute: () => boolean }>,
): Promise<unknown> {
  if (signal.aborted || (error instanceof Error && error.name === 'NextTuiAuthError')) return error;
  try {
    const { provider, hasRoute } = await judge();
    if (provider !== 'auto' || hasRoute()) return error;
    const { NextTuiAuthError } = await import('./next-auth-preflight.js');
    const relabelled = new NextTuiAuthError('llm-unset');
    // The card is chosen by kind; the original text stays the message, so logs and callers keep the child's own reason.
    if (error instanceof Error && error.message) relabelled.message = error.message;
    return relabelled;
  } catch { return error; }
}

async function runLocalChatTurnOnce(
  sessionId: string,
  text: string,
  signal: AbortSignal,
  cli = process.argv[1],
  writePrompt?: (payload: string) => Promise<void>,
  onDelta?: (text: string, replace?: boolean, source?: 'assistant-text') => void,
  compact: LocalChatTurnCompact = {},
  attachments: readonly string[] = [],
  onStatus?: (line: string) => void,
  onAgent?: (event: AgentDisplayEvent) => void,
  onShellActivity?: WaitingTurn['onShellActivity'],
  onToolActivity?: WaitingTurn['onToolActivity'],
  onPushNowResult?: WaitingTurn['onPushNowResult'],
  onGraphProgress?: WaitingTurn['onGraphProgress'],
  from?: MessageSource,
  /** Called after the prompt is flushed to the child, not an acknowledgement from the provider. */
  onPromptWritten?: () => void,
  workReferences?: readonly import('../core-turn/seat-owner-check.js').WorkReference[],
): Promise<{ goalComplete: boolean; goalStopReason?: string; goalCompletionVia?: string; planOutcome?: PlanWire; processWait?: ProcessWaitState }> {
  if (signal.aborted) throw new Error('응답을 취소했습니다');
  if (!cli) throw new Error('elanous CLI entry is unavailable');
  // SEAT-MODEL-DESIRED: a seat converges on its world-ledger model at this turn boundary (before the auth preflight reads the
  // selection) — the same session selection /model sets, so the transcript and context stay; never throws.
  await (await import('./seat-model-converge.js')).convergeSeatModelForSession(sessionId);
  // An auth refusal in the child can leave the Next TUI waiting indefinitely.
  // Resolve the same provider auth before starting the turn, request one bounded
  // owner mirror refresh on a missing mirror, then use the normal error card.
  const cfg = (await import('../user-config.js')).getUserConfig();
  const selection = getSessionProvider(sessionId);
  if ((selection?.provider ?? cfg.llm.provider) === 'openai-codex') {
    const effectiveCfg = await configForSessionProviderTurn(cfg, selection);
    const { preflightNextTuiAuth, requestOwnerMirrorOnce } = await import('./next-auth-preflight.js');
    const { loadFreshCodexAuthState, readCodexOwnerMirrorForRun } = await import('../oauth/codex.js');
    const { shouldUseCodexOwnerMirror } = await import('../oauth/codex-owner-mirror.js');
    const remote = shouldUseCodexOwnerMirror(effectiveCfg);
    let selectedStoreKey: string | undefined;
    await preflightNextTuiAuth(effectiveCfg, {
      load: async () => remote ? readCodexOwnerMirrorForRun().state
        : loadFreshCodexAuthState({ onSelectedAccount: (storeKey) => { selectedStoreKey = storeKey; } }),
      request: () => requestOwnerMirrorOnce(effectiveCfg),
      observe: (reason, requested) => {
        try { debug.log('llm.auth', 'next-tui-mirror-request', { reason, requested }); }
        catch { /* observation cannot block the turn */ }
      },
      // CODEX-OWNER-SELF-REFRESH — the owner refreshes locally and rotates; it never asks itself for a mirror.
      ...(remote ? {} : { owner: {
        recover: async () => (await import('./next-auth-owner-recovery.js')).recoverOwnerCodexAuthLive(selectedStoreKey),
        observe: (result, reason) => {
          try { debug.log('llm.auth', 'next-tui-owner-recovery', { reason, ...result }, result.ok ? {} : { level: 'warn' }); }
          catch { /* observation cannot block the turn */ }
        },
      } }),
    });
  }
  // TUI-GLM-PROVIDER-USES-ZAI-CODING-PLAN — a glm turn without a Z.ai Coding Plan key shows that reason
  // on the normal error card instead of a 0s generic failure from the child.
  if ((selection?.provider ?? cfg.llm.provider) === 'glm') {
    const { zaiCodingPlanAvailable } = await import('../llm/zai-coding-plan.js');
    (await import('./next-auth-preflight.js')).preflightNextTuiGlmAuth('glm', () => zaiCodingPlanAvailable());
  }
  // SEAT-MODEL-SURVIVES-MIGRATION: a new session of a seat (boot · update-all migration) gets the seat's last /model back.
  try {
    const restored = (require('../tui/slash/model.js') as typeof import('../tui/slash/model.js')).restoreSeatTier(sessionId);
    if (restored) debug.log('seat', 'seat.tier-restored', { seat: restored.seat, sessionId, tier: restored.tier, choice: restored.choice, at: restored.at });
  } catch { /* routing never blocks a turn */ }
  // MODEL-BY-DIFFICULTY: before the child check, so a model switch from the seat directive is a normal provider switch.
  applySeatModelForSession(sessionId);
  // A resumed session id may be selected in another test universe. Its sticky
  // child must not keep reading or writing memory in the previous universe.
  const existing = sessions.get(sessionId);
  if (existing && existing.instanceRoot !== effectiveInstanceRoot()) await closeLocalChatSession(sessionId);
  // A /provider switch after the child started must not leave the child on the old provider.
  else if (existing && existing.providerKey !== sessionProviderChildEnv(getSessionProvider(sessionId)).key) await closeLocalChatSession(sessionId);
  const started = performance.now();
  let compactImportMs: number | null = null;
  let compactMs: number | null = null;
  let compactReason = 'preparing';
  let reusedChild: boolean | null = null;
  let childCreateMs: number | null = null;
  let dispatchMs: number | null = null;
  let firstDeltaMs: number | null = null;
  let firstAssistantTextMs: number | null = null;
  let outcome: 'completed' | 'error' = 'error';
  const observeLatency = (outcome: 'completed' | 'error' | 'cancelled'): void => {
    try {
      debug.log('tui.next', 'turn-latency', {
        sessionId, scope: 'post-preflight-to-result', compactReason, compactImportMs, compactMs,
        reusedChild, childCreateMs, dispatchMs, firstDeltaMs, firstAssistantTextMs,
        totalMs: performance.now() - started, outcome,
      });
    } catch { /* observation must not change transport or renderer behavior */ }
  };
  // Once timing starts, preparation, cancellation and constructor failures also terminate here.
  try {
    // Empty sessions have nothing to compact. Avoid loading the summarizer/provider graph or
    // resolving its default model on this first-answer path; populated sessions keep the same
    // pre-turn store rewrite, threshold, failure fallback and selected model as before.
    if ((compact.deps?.config ?? cfg.chat.autoCompact).enabled) {
      let hasHistory = true;
      // Stat the canonical transcript instead of parsing a populated history twice.
      // Missing/zero-byte files are provably empty; other read failures keep the old boundary.
      try { hasHistory = statSync(sessionFile(sessionId)).size > 0; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') hasHistory = false;
      }
      if (hasHistory) {
        const importing = performance.now();
        const { compactNextTuiSession } = await import('../tui/slash/compact.js')
          .finally(() => { compactImportMs = performance.now() - importing; });
        const compacting = performance.now();
        const compacted = await compactNextTuiSession(sessionId, { force: false,
          modelId: selection?.model ?? (selection ? (await import('../user-config.js')).PROVIDER_DEFAULT_MODEL[selection.provider] : undefined)
            ?? localChatModel(sessionId) }, compact.deps)
          .finally(() => { compactMs = performance.now() - compacting; });
        compactReason = compacted.reason;
        if (compacted.fired) {
          try { compact.onCompact?.(compacted); } catch { /* status observers cannot break the turn */ }
        }
      } else {
        compactReason = 'empty-session';
        compactImportMs = compactMs = 0;
      }
    } else {
      compactReason = 'disabled';
      compactImportMs = compactMs = 0;
    }
    if (signal.aborted) throw new Error('응답을 취소했습니다');
    const creating = performance.now();
    reusedChild = sessions.has(sessionId);
    let session: LocalChatSession;
    try { session = sessions.get(sessionId) ?? new LocalChatSession(sessionId, cli); }
    finally { childCreateMs = performance.now() - creating; }
    sessions.set(sessionId, session);
    dispatchMs = performance.now() - started;
    // CAPSULE-B2 — Esc cancels the turn, not the child; the child gets a grace to settle, then the old close.
    let cancelFallback: ReturnType<typeof setTimeout> | undefined;
    const abort = (): void => {
      if (!session.cancelTurn(signal.reason === 'stall' ? signal.reason : undefined)) { void closeLocalChatSession(sessionId); return; }
      cancelFallback = setTimeout(() => {
        emitTurnLife('turn-life:turn-cancel-fallback-close', { sessionId, graceMs: TURN_CANCEL_GRACE_MS });
        void closeLocalChatSession(sessionId);
      }, TURN_CANCEL_GRACE_MS);
      cancelFallback.unref?.();
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    let result: TurnResult;
    try {
      result = await session.turn(text, writePrompt, (delta, replace, source) => {
        if (!signal.aborted) {
          if (delta.length > 0) {
            firstDeltaMs ??= performance.now() - started;
            if (source === 'assistant-text') firstAssistantTextMs ??= performance.now() - started;
          }
          onDelta?.(delta, replace, source);
        }
      }, attachments, (line) => { if (!signal.aborted) onStatus?.(line); }, (event) => { if (!signal.aborted) onAgent?.(event); },
      (block) => { if (!signal.aborted) compact.onMessageBlock?.(block); },
      (event) => { if (!signal.aborted) onShellActivity?.(event); },
      (event) => { if (!signal.aborted) onToolActivity?.(event); },
      (event) => { if (!signal.aborted) onPushNowResult?.(event); },
      (usage) => { if (!signal.aborted) compact.onMeasuredUsage?.(usage); },
      (event) => { if (!signal.aborted) onGraphProgress?.(event); }, from, onPromptWritten, workReferences);
    } catch (error) {
      if (signal.aborted) throw new Error('응답을 취소했습니다');
      await closeLocalChatSession(sessionId);
      throw error;
    } finally {
      if (cancelFallback) clearTimeout(cancelFallback);
      signal.removeEventListener('abort', abort);
    }
    if (signal.aborted) throw new Error('응답을 취소했습니다');
    // A completed JSONL error frame is a turn failure, not a transport failure:
    // the child still owns live tasks and buffered notifications for retry.
    if (result.error) throw new Error(result.error);
    if (result.model) lastModels.set(sessionId, result.model);
    if (result.provider) {
      try {
        const { debug } = await import('../debug/log.js');
        debug.log('llm.route-decision', 'local-chat-executed', {
          surface: 'tui-local', sessionId, provider: result.provider, model: result.model ?? null,
        });
      } catch { /* observation must not fail a completed turn */ }
    }
    // The route observation import yields after the earlier result check.
    // Match the caller's terminal result to a cancellation received during that await.
    if (signal.aborted) throw new Error('응답을 취소했습니다');
    outcome = 'completed';
    // SEAT-HUMAN-GOAL-PIN ④: child 의 완료 선언(update_goal complete)만 부모 핀을 해제한다 —
    // structured-final·상태질문 종결은 그 턴의 종결일 뿐 핀은 유지한다(OP #131052 · wire 계약).
    if (shouldReleasePinForGoalLoop({ stopReason: result.goalStopReason ?? '', completionVia: result.goalCompletionVia as GoalCompletionVia | undefined })) {
      releasePinnedGoal(sessionId, sessionGoalPinStore());
    } else if (shouldReleasePinAfterAnsweredTurn({ from, answered: firstAssistantTextMs !== null, goalStopReason: typeof result.goalStopReason === 'string' ? result.goalStopReason : undefined })) {
      // GOAL-PIN-RELEASE: 답이 나간 사람 턴 + 활성 골 루프 없음 → 처리된 줄이 상태줄에 남지 않게 푼다.
      releasePinnedGoal(sessionId, sessionGoalPinStore());
    }
    return {
      goalComplete: result.goalComplete === true,
      ...(typeof result.goalStopReason === 'string' ? { goalStopReason: result.goalStopReason } : {}),
      ...(typeof result.goalCompletionVia === 'string' ? { goalCompletionVia: result.goalCompletionVia } : {}),
      ...(() => { const planOutcome = parsePlanWire(result.planOutcome); return planOutcome ? { planOutcome } : {}; })(),
      ...(() => { const processWait = parseProcessWaitWire(result.processWait); return processWait ? { processWait } : {}; })(),
    };
  } finally {
    observeLatency(signal.aborted ? 'cancelled' : outcome);
  }
}
