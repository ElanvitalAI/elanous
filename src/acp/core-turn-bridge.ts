import { openToolAsk, withTold } from './open-tool-ask.js';
import { CODING_AGENT_NEVER, codingAgentQuestion, codingAgentRefusal, isAgreed, rememberAgreed, saidYesTo, startsCodingAgent, typesIntoTerminal, typingAsksAnew, typingQuestion } from './coding-agent-ask.js';
import { pagePictureTool, pictureQuestion, pictureToAskAbout, withPictureYes } from '../works/chat-picture.js';
import { getSessionCwd } from '../session/working-dir.js';
import { rememberConversationAttachments } from '../browser-shared/browser-file-authority.js';
import { filesOf, keepAttachments } from '../boot/attachment-keep.js';
import { defaultAttachmentBaseDir, madeFor } from '../boot/attachment-store.js';
import { askAtOnce, CLOSED_PLACE_ELSEWHERE, closedPlaceAvailable, closedPlaceNote, closedPlaceRefusal, inClosedPlace, OUTSIDE_CLOSED_PLACE, passedOver, passedOverNote, type AskWords } from '../shell-primitive/closed-place.js';
import { detachExplicitBackground, hasBackgroundJob } from '../skills/tools/index.js';
import { deleteAfterYes } from './folder-delete-ask.js';
import { deletesFolders, withAgreedDelete } from '../shell-primitive/folder-delete.js';
import { resolve } from 'node:path';
import { overwrites } from './overwrites.js';
import { terminalPowerShellLine } from '../platform/windows-line-shell.js';
import { isLookOnlyCall, plainShellCommand } from './look-only-command.js';
import { roomTurnMaterial } from '../rooms/room-turn-material.js';
import { handTurn, personSaid, saidAt, type HandTurn } from '../browser-shared/hand-hold.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { handFileCallReject } from '../shell-primitive/hand-files.js';
import { madeFiles, mayBeMade, namedByPerson, takeAway } from '../shell-primitive/new-files.js';
const TERMINAL_POWERSHELL: AskWords = { en: 'It opens a terminal with PowerShell and runs this line there. What the line changes or deletes stays so.', ko: '터미널을 PowerShell 로 열고 이 줄을 실행합니다. 이 줄이 바꾸거나 지운 것은 그대로 남습니다.' };
const PS_ALONE = /^\s*ps(\s+[\w=,-]+)*\s*$/;
import { preserveFinalSupplement } from '../core-turn/final-supplement.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
// UI-Core arc Phase U3b Step 2 — ACP server ↔ runCoreTurn bridge.
//
// Turns an AcpTurnContext (the minimal per-prompt shape the ACP
// server handler sees) into a runCoreTurn invocation. Production
// boot injects the returned handler via `AcpServerOptions.runTurn`;
// the echo stub in `runAcpServer` stays in place as the no-DI
// fallback so the current smoke path keeps working while the richer
// wiring lands piecewise.
//
// What the bridge owns:
//   - Abort bridging. ACP exposes cancellation via a polled flag
//     (`AcpTurnContext.isAborted()`), but `streamLLMWithTools`
//     expects an `AbortSignal`. This module polls the flag on a
//     short interval and flips an AbortController so cancellation
//     feels responsive without needing a protocol-level push.
//   - Callback routing. `onText` deltas flow to `push()` so the
//     parent ACP client sees streaming text. Tool events and
//     turn-complete messages are forwarded to caller-supplied hooks
//     for history persistence.
//
// What the bridge deliberately does NOT own:
//   - Message assembly. Callers inject `getMessages` so the
//     messenger bot, the dashboard, or the web port can each
//     assemble history the way they already do. A default helper
//     (`defaultAcpMessagesSeed`) ships for ports that have no
//     persistence layer yet.
//   - Tool catalog / dispatch. The bridge is LLM-provider-agnostic
//     but NOT tool-set-agnostic — different hosts expose different
//     tool surfaces. Callers inject both sides.
//
// Where this file lives: `src/acp/` keeps the bridge on the ACP-
// side of the fabric, where tests can pull it alongside
// `server.ts` without crossing into dashboard territory. The
// headless-core guard test asserts the bridge stays TUI-free so
// Core really can run headless.

import { nextTurnFallbackProvider, resolveDefaultProvider, type LLMMessage, type LLMProvider, type ContentBlock } from '../llm.js';
import { readAutohealProviderFallback } from '../self-health/autoheal.js';
import { debug, redactSecretText } from '../debug/log.js';
import { CoreTurnAuthRejectedError } from '../core-turn/auth-rejected-notice.js';
import { globalTaskNotificationQueue, renderTaskNotificationsXml } from '../agent/task-notification.js';
import {
  coreTurnOriginOfInputSource,
  runCoreTurn,
} from '../core-turn/run-core-turn.js';
import { readInputSourceMeta } from './input-source-meta.js';
import type { CoreTurnContext } from '../core-turn/types.js';
import { runGoalLoop } from '../core-turn/run-goal-loop.js';
import { coreAdvisorForGoalLoop } from '../core-turn/core-advisor-wiring.js';
import type { CoreTurnDispatchTool } from '../core-turn/types.js';
import { stripGoalRepeatReadbackPreface } from '../core-turn/run-goal-loop.js';
import { getUserConfig } from '../user-config/reader.js';
import { getModelFamily } from '../models/prompts.js';
import { resolveModelContextWindow } from '../models/context-window.js';
import type { AcpServerOptions, AcpTurnContext } from './server.js';
import { asksAboutFrontPage, typedWords } from '../browser-shared/front-page.js';
import { keepOwnWords, ownMessages } from '../browser-shared/person-named-site.js';
import { acpToolDenialResult, type AcpToolApprovalResult } from './tool-approval.js';
import { isPaidStudioTool } from '../kit/studio-mcp/paid-policy.js';
import { mcpToolAsk } from '../mcp/tool-asks.js';
import { withMcpCallApproval, withoutPerson } from '../mcp/call-approval.js';
import { readOriginSessionMeta } from './origin-session-meta.js';
import { isFactQuestion } from './fact-question.js';
import { resolveSessionSurfaceProfile } from '../session-runtime/index.js';
import { classifyTuiChatIntent, type TuiChatRoute } from '../core-turn/short-question.js';
import { HARNESS_ROLE_ENV } from '../harness/harness-space.js';
import { RESEARCH_TOOL_ALLOWLIST, RESEARCH_TURN_MAX_TOOL_TURNS } from '../core-turn/research-policy.js';
import { decideTurnBudget, seatFromEnv } from './turn-budget.js';
import { noteTurnModel } from './answer-sums.js';
import { isResearchAgentIntent } from '../tool-hints/signals.js';
import { createReasoningThoughtBuffer } from './reasoning-thought-buffer.js';
import { scanTurnSignalsAsync, type TurnObservation } from '../lessons/lesson-turn-signals.js';
import {
  requestSizePolicy,
  createRequestSizeGuard,
  estimateRequestChars,
  formatRequestSizeStatus,
  type RequestSizeGuard,
  type RunCompactPipeline,
} from '../session/request-size-guard.js';

const FACT_QUESTION_INSTRUCTION = '사실·최신 정보 질문이다. WebSearch 를 1~2회 쓰고 검색 결과(제목·스니펫·URL)로 답하라. 출처 링크를 붙여라. 셸·브라우저·파일 도구는 검색 결과로 부족할 때만. 도구 예산에 닿으면 지금까지 근거로 답하고 끝에 «더 찾아볼까요?»를 붙여라.';

// 읽기·분석 keeps every tool (it reads files and state) and only leaves the goal loop.
type QuickTuiRoute = Exclude<TuiChatRoute, '코딩·구현' | '읽기·분석'>;

// An allowlist, not a denylist: a new repository writer cannot slip into a quick turn.
// memory_recall is read-only and on every quick route: the self-access discipline (agent/self-ambient.ts) tells
// every turn to recall before judging, so a route without it asked for a tool it could not call (TUI-SEAT-MEMORY-SCOPE).
const QUICK_TOOLS: Record<QuickTuiRoute, readonly string[]> = {
  '조회': ['decisions_pending', 'ops_seats', 'ops_status', 'release_status', 'logs_query', 'context_now', 'memory_recall', 'Read'],
  '설정 변경': ['DashboardConfigGet', 'DashboardConfigSet', 'LlmListAvailableModels', 'prompt_getRuntimeConfig', 'prompt_setRuntimeConfig', 'view_getConfig', 'view_applyRuntimeConfig', 'view_saveConfig', 'memory_recall'],
  // MsgList is a read-only ledger listing (never acks); MsgPost · MsgAck · RunShell · Bash stay out (TUI-QUICK-ROUTE-EXPLICIT-CMD).
  '조사': RESEARCH_TOOL_ALLOWLIST,
  // ScheduleWakeup (H5) wakes this TUI in-process; schedule_manage is OS cron — both belong to «상시 일».
  '상시 일': ['schedule_manage', 'schedule_list', 'schedule_create', 'schedule_update', 'ScheduleWakeup', 'session_manage', 'ops_status', 'memory_recall'],
};

export function toolsForTuiRoute(tools: readonly LLMToolSpec[], route: QuickTuiRoute): LLMToolSpec[] {
  const preferred = QUICK_TOOLS[route];
  return preferred.flatMap((name) => tools.filter((tool) => tool.name === name));
}

export interface CoreTurnBridgeDeps {
  /** Build the seed message list for this ACP prompt. Implementations
   *  typically concatenate per-session history with
   *  `{ role: 'user', content: userText }` and prepend a system
   *  message. */
  getMessages: (ctx: {
    sessionId: string;
    userText: string;
    /** Step 2 of platform-evolution arc — full inbound ACP
     *  ContentBlock[] preserved verbatim from the PromptRequest.
     *  daemon-runtime's getMessages uses this to keep image / file
     *  blocks intact when persisting the user message; legacy
     *  text-only handlers can ignore (use `userText`). Optional
     *  for backward compat with tests / non-ACP callers (e.g.
     *  defaultAcpMessagesSeed). When omitted, the handler should
     *  derive content from `userText` only. */
    promptBlocks?: import('@agentclientprotocol/sdk').ContentBlock[];
    /** Optional ACP `_meta` blob from the inbound PromptRequest.
     *  Source-aware runtimes can use this to preserve channel/input
     *  provenance without coupling the bridge to a single surface. */
    promptMeta?: Readonly<Record<string, unknown>>;
  }) => LLMMessage[] | Promise<LLMMessage[]>;
  /** Tool catalog for this turn. Return `[]` for text-only and the
   *  loop will take `streamLLMWithTools`'s no-tool fallback path.
   *
   *  Phase 5a — ctx carries `userText` alongside `sessionId` so the
   *  dashboard's `buildSessionRuntimeToolSpecs` (which selects tool
   *  families from user-text intent) can run via this getter without
   *  having to stash the prompt on the side. `getMessages` already
   *  receives `userText`; passing it here keeps the two contracts
   *  symmetric. */
  getTools: (ctx: {
    sessionId: string;
    userText: string;
  }) => LLMToolSpec[] | Promise<LLMToolSpec[]>;
  /** Tool dispatcher. Never invoked when `getTools` returns `[]`. */
  dispatchTool: CoreTurnDispatchTool;
  /** Optional: persist the turn's accumulated assistant + tool blocks
   *  back into the host's history store. Mirrors
   *  `CoreTurnCallbacks.onTurnComplete`. */
  onTurnComplete?: (ctx: {
    sessionId: string;
    newMessages: LLMMessage[];
  }) => void | Promise<void>;
  /** Optional: per-turn model override. Omit to defer to the
   *  provider's default resolution (same as `streamLLMWithTools`). */
  resolveModel?: (ctx: { sessionId: string; userText: string }) => string | undefined;
  /** HANBIT-PROJECT-ACP-RESEARCH (예행 4 · 12-08) — how this prompt enters web research. A project-bound desktop chat answers
   *  from its project first ('on-request': the web tools stay with the model, no question-plan route) — the HTTP prompt path
   *  already did this (session-context.ts promptResearchEntry); the ACP path the desktop app uses did not, so
   *  «로봇사업부 과제 몇 개야?» sometimes went to web search («미확인» · 신문 출처). Omit = the structured route. */
  resolveResearchEntry?: (ctx: { sessionId: string; userText?: string; promptMeta?: Readonly<Record<string, unknown>> }) => 'on-request' | undefined;
  /** Optional: per-turn max tool-loop turns. */
  resolveMaxToolTurns?: (ctx: { sessionId: string }) => number | undefined;
  /** Optional: conditional tool-loop budget extension, forwarded to
   *  `runCoreTurn` (PLAN-multi-surface-pty-shell M3). Daemon hosts set
   *  this when their tool surface exposes the PtyShell family so
   *  driving a headless terminal earns extra rounds. */
  budgetGrant?: import('../llm.js').LLMOpts['budgetGrant'];
  /** Optional: override the abort-poll interval. Tests flatten this
   *  to 1ms so they don't spend real wall clock waiting for the
   *  flag to propagate. */
  abortPollMs?: number;
  /** Only the in-process dashboard session opts into TUI routing; daemon ACP stays unchanged. */
  tuiRouting?: boolean;
  /** TUI-H1-SEAT-GOALLOOP — the seat this TUI works for (`detectSeatTui`), read per turn. null/absent = a human
   *  conversation TUI (routing unchanged). A seat TUI sends operational directives to the goal loop. */
  resolveSeat?: () => string | null;
  /** TUI-TOKEN-GUARD-WIRE — host write-back for the #32254 request-size cap.
   *  Compacts the host's own history store (the one `getMessages` reads) in place
   *  so the next prompt does not reload the original. The bridge re-reads
   *  `getMessages` after `fired:true`. Only consulted on `tuiRouting` turns. */
  compactPersistedHistory?: (ctx: {
    sessionId: string;
    userText: string;
    requestChars: number;
    maxChars: number;
  }) => Promise<{ fired: boolean; reason: string }>;
  /** Write back the canonical live-compacted provider history to the host
   *  session store before the compacted request is sent. Hosts that support
   *  resume must persist this replacement, not merely the first preflight pass. */
  persistCompactedHistory?: (ctx: {
    sessionId: string;
    userText: string;
    messages: LLMMessage[];
  }) => void | Promise<void>;
  /** Test seam for the live compaction boundary. */
  requestSizeRunCompactPipeline?: RunCompactPipeline;
  /** Override the request-size cap (tests). Defaults to `chat.requestSize.maxChars`. */
  requestSizeMaxChars?: number;
  /** POST-TURN-LESSON-REVIEW — friction 원장(stateDir) 루트. 생략 시 운영 기본(elanousStateRoot).
   *  시험은 임시 디렉터리를 주입해 브리지→원장 배선을 직접 검증한다. */
  lessonStateDir?: string;
}

/** Default abort-poll cadence. 50ms = 20 Hz: responsive without
 *  pegging the event loop. */
export const DEFAULT_BRIDGE_ABORT_POLL_MS = 50;

/** The owner's own chat (web, phone, desktop): not a member's, not a room's (a bot answers there for other people too), not a scheduled
 *  or started turn. A coding AI may be asked about only here, and a saved sign-in is used without a question only here. */
function ownersOwnChat(turnCtx: AcpTurnContext): boolean {
  return !!turnCtx.approveTool && ownersMessage(turnCtx);
}
function ownersMessage(turnCtx: AcpTurnContext): boolean {
  return coreTurnOriginOfInputSource(readInputSourceMeta(turnCtx.promptMeta as Record<string, unknown> | undefined)?.kind) !== 'machine'
    && turnCtx.audience === 'operator' && !!turnCtx.webClient && !roomTurnMaterial(turnCtx.sessionId);
}

/** Whose turn this is, for the hands of this computer (hand-hold.ts): a message the owner wrote after the stop lets them go on. */
function handTurnOf(turnCtx: AcpTurnContext): HandTurn {
  const arrivedAt = turnCtx.arrivedAt ?? Date.now();
  const said = ownersMessage(turnCtx) ? saidAt(arrivedAt, (turnCtx.promptMeta?.elanous as { typed?: unknown } | undefined)?.typed) : undefined;
  if (said === undefined) return { begunAt: arrivedAt, said: false };
  personSaid(effectiveInstanceRoot(), said);
  return { begunAt: said, said: true };
}

/** PCH-2b — ask the ACP client before a write/shell tool runs. A denied,
 *  cancelled or timed-out tool is not run; the LLM gets a «not run» result. */
export function acpApprovalGatedDispatch(
  turnCtx: AcpTurnContext,
  dispatchTool: CoreTurnDispatchTool,
  signal: AbortSignal,
): CoreTurnDispatchTool {
  if (!turnCtx.approveTool && !turnCtx.approvePaidTool && typeof turnCtx.requestApproval !== 'function') return dispatchTool;
  // The desktop chat sends no input source: a turn is a person's unless it says it was scheduled or started by a tool.
  const interactive = coreTurnOriginOfInputSource(readInputSourceMeta(turnCtx.promptMeta as Record<string, unknown> | undefined)?.kind) !== 'machine';
  if (interactive) rememberConversationAttachments(turnCtx.sessionId, turnCtx.promptBlocks ?? []);
  // HARMLESS-COMMANDS-DO-NOT-ASK — the person's own chat only: a member, a scheduled or a started turn is as before.
  // A room's turn is as before too: what a command reads there would be said to the other people of the room.
  const closedFirst = interactive && turnCtx.audience === 'operator' && !roomTurnMaterial(turnCtx.sessionId) && !!turnCtx.approveTool && closedPlaceAvailable();
  // What each command of this turn met in the closed place: the words of the question, or null when it ran to its end there.
  const triedClosed = new Map<string, AskWords | null>();
  const notWritten = new Map<string, string>(); // the file the closed place did not let a command write
  // NEW-FILES-DO-NOT-ASK — the folders the person named in this line, and the one line the answer says for each new file.
  const named = namedByPerson(closedFirst ? turnCtx.userText : '');
  const folders = [...named.folders];
  const sayNew = async (paths: readonly string[]): Promise<void> => {
    for (const path of paths) {
      debug.log('acp.approval', 'new-file', { sessionId: turnCtx.sessionId });
      await turnCtx.push(`\n${/[가-힣]/.test(turnCtx.userText) ? '새 파일' : 'New file'}: ${path}\n`);
    }
  };
  const typedInto = new Set<string>(); // terminals the person let this turn type into
  // ATTACHMENTS-LEAVE-TMP — the chat's own files are noted as its own: what the person names in this turn and what a tool makes in
  // it. Only those open in the closed place (see closed-place.ts).
  const shelf = defaultAttachmentBaseDir(), owner = `chat:${turnCtx.sessionId}`;
  if (closedFirst) {
    keepAttachments(shelf, owner, turnCtx.userText ?? '');
    const plainDispatch = dispatchTool;
    dispatchTool = async (name, args, dispatchCtx) => {
      const made = new Set<string>();
      try { return await madeFor.run(made, () => plainDispatch(name, args, dispatchCtx)); } finally { if (made.size) keepAttachments(shelf, owner, [...made].join(' ')); }
    };
  }
  return async (name, args, dispatchCtx) => {
    const paid = isPaidStudioTool(name);
    // A tool nobody allowed yet is asked about here instead of being refused without a word. Work nobody sits in front of keeps the refusal.
    const mcpAsk = interactive && !paid ? mcpToolAsk(name) : undefined;
    const approveTool = turnCtx.approveTool ?? (paid || mcpAsk ? turnCtx.approvePaidTool : undefined);
    if (signal.aborted || turnCtx.isAborted()) return acpToolDenialResult(name, 'cancelled');
    // The files of the person's stop: refused, and no question is made of it.
    const hands = handFileCallReject(args, turnCtx.cwd || getSessionCwd());
    if (hands) return { error: hands, code: 'refused' };
    const callId = dispatchCtx?.callId ?? crypto.randomUUID();
    // CODING-AGENT-ASKS — see coding-agent-ask.ts. `webClient` is the person's web, phone or desktop chat.
    const typing = typesIntoTerminal(name, args);
    if (startsCodingAgent(name) || typing) {
      const never = !interactive || turnCtx.audience === 'member' || !!roomTurnMaterial(turnCtx.sessionId) || (!!turnCtx.webClient && turnCtx.audience !== 'operator');
      const owner = ownersOwnChat(turnCtx);
      const refusal = never ? CODING_AGENT_NEVER : owner && !typing ? codingAgentRefusal(name, args) : null;
      if (refusal) {
        debug.log('acp.approval', 'coding-agent', { sessionId: turnCtx.sessionId, tool: name, refused: true });
        return { error: refusal, code: 'coding-agent-refused' };
      }
      if (owner) {
        const id = String((typing ? args.ptyId : args.sessionId) ?? '');
        const before = isAgreed(turnCtx.sessionId, id) || typedInto.has(id);
        // A password prompt on the screen asks anew: looked at only when the terminal was agreed to.
        const screen = typing && before ? JSON.stringify(await dispatchTool('PtyControl', { ptyId: id, action: 'snapshot' }, dispatchCtx)) : '';
        if (before && !(typing && typingAsksAnew(args, screen))) return dispatchTool(name, args, dispatchCtx);
        // FIX-IT-FROM-THE-CHAT — what cannot be handed on is said before the person is asked, not after.
        const unfit = name === 'app_fix' ? await (await import('../domains/app-fix-tool.js')).checkFix(args, turnCtx.sessionId) : null;
        if (unfit && !('files' in unfit)) return unfit;
        const asked = typing || args.cwd ? args : { ...args, cwd: turnCtx.cwd || getSessionCwd() };
        const answer = await turnCtx.approveTool!({ toolCallId: callId, toolName: name, toolArgs: asked, plain: typing ? typingQuestion(asked) : codingAgentQuestion(asked, turnCtx.userText, name) });
        debug.log('acp.approval', 'coding-agent', { sessionId: turnCtx.sessionId, tool: name, allowed: answer.allowed });
        if (!answer.allowed) return acpToolDenialResult(name, answer.reason);
        if (signal.aborted || turnCtx.isAborted()) return acpToolDenialResult(name, 'cancelled');
        const done = await saidYesTo.run(name, () => dispatchTool(name, typing ? args : asked, dispatchCtx));
        if (typing) typedInto.add(id); else rememberAgreed(turnCtx.sessionId, done);
        return done;
      }
    }
    // PAGE-PICTURE-IS-WHOLE — a picture file that was not given in this chat: asked about in the owner's own chat, refused by the tool elsewhere.
    if (name === pagePictureTool.name && interactive && turnCtx.webClient && turnCtx.audience === 'operator' && turnCtx.approveTool && !roomTurnMaterial(turnCtx.sessionId)) {
      const file = pictureToAskAbout(args, { chat: turnCtx.sessionId });
      if (file) {
        const answer = await turnCtx.approveTool({ toolCallId: callId, toolName: name, toolArgs: args, plain: pictureQuestion(file) });
        debug.log('acp.approval', 'page-picture', { sessionId: turnCtx.sessionId, allowed: answer.allowed });
        if (!answer.allowed) return acpToolDenialResult(name, answer.reason);
        if (signal.aborted || turnCtx.isAborted()) return acpToolDenialResult(name, 'cancelled');
        return withPictureYes(file, () => dispatchTool(name, args, dispatchCtx));
      }
    }
    // Typing into a coding AI the person said yes to is not asked about a second time.
    if (name === 'PtyShellSend' && turnCtx.webClient && turnCtx.audience === 'operator' && isAgreed(turnCtx.sessionId, args.process_id)) return dispatchTool(name, args, dispatchCtx);
    // OPEN-TOOLS-ASK — see open-tool-ask.ts: the person's web, phone or desktop chat only.
    const asksHere = interactive && !!turnCtx.webClient && turnCtx.audience === 'operator' && !!turnCtx.approveTool;
    let plain: AskWords | undefined = asksHere ? openToolAsk(name, args) ?? undefined : undefined;
    // CHAT-DELETES-A-FOLDER — the guard of the shell refuses it where nobody can be asked; in the owner's own chat somebody can.
    const erase = ownersOwnChat(turnCtx) ? plainShellCommand(name, args) : null;
    if (erase && deletesFolders(erase)) {
      let asked = 0;
      return deleteAfterYes({ command: erase, cwd: turnCtx.cwd || getSessionCwd(),
        ask: (one, words) => turnCtx.approveTool!({ toolCallId: (asked += 1) === 1 ? callId : `${callId}-${asked}`, toolName: name, toolArgs: { ...args, command: one }, plain: words }),
        run: (one) => dispatchTool(name, { ...args, command: one }, dispatchCtx),
        denied: (reason) => acpToolDenialResult(name, reason), stopped: () => signal.aborted || turnCtx.isAborted() });
    }
    // WIN-POWERSHELL-TOOL-ASKS-LIKE-BASH — more than looking is asked about in the owner's own chat only; elsewhere the tool itself says that it did not run.
    // A line that the terminal opens in PowerShell is the same question, asked each time: the terminal runs it as it stands, with the person's own profile.
    const inTerminal = terminalPowerShellLine(name, args);
    const powerShell = inTerminal ?? (name.replace(/^functions\./, '') === 'PowerShell' && typeof args.command === 'string' && !isLookOnlyCall(name, args) ? args.command : null);
    const { cmd: _line, ...others } = args;
    const asked = inTerminal === null ? { toolName: name, toolArgs: args } : { toolName: 'PowerShell', toolArgs: { ...others, command: inTerminal } };
    if (inTerminal !== null) plain ??= TERMINAL_POWERSHELL;
    // Until a safe isolated preview is available, never imply that the effects were measured.
    if (inTerminal === null && powerShell !== null && asksHere) plain = {
      en: 'This script can change or delete things. What it would affect cannot be shown before it runs. Nothing runs until you agree.',
      ko: '이 스크립트는 이 컴퓨터의 것을 바꾸거나 지울 수 있어요. 무엇이 바뀌는지는 미리 보여 드릴 수 없어요. 허락하시기 전에는 아무것도 실행하지 않아요.',
    };
    if (powerShell !== null && !ownersOwnChat(turnCtx)) return dispatchTool(name, args, dispatchCtx);
    const command = closedFirst ? plainShellCommand(name, args) : null;
    // The same command again gets the same question (the person's no stands for this turn); one that ran to its end and is asked
    // for again is asked about, as it may have to change something for real. What only looks goes to the closed place each time.
    if (command) {
      const lookOnly = isLookOnlyCall(name, args);
      const before = triedClosed.get(command);
      plain = askAtOnce(command, hasBackgroundJob(command) || detachExplicitBackground(command) !== command)
        ?? before ?? (before === null && !lookOnly ? OUTSIDE_CLOSED_PLACE : undefined);
      if (!plain) {
        const open = filesOf(shelf, owner);
        const tried = await inClosedPlace(() => dispatchTool(name, args, dispatchCtx), folders, named, open);
        // A call that never reached the shell was refused by a guard before it: that answer stands.
        const result = tried.result as { exitCode?: number; stdout?: string; stderr?: string };
        const passed = tried.entered ? passedOver(command, result) : null;
        const files = madeFiles(tried.newFiles);
        const refusal: ReturnType<typeof closedPlaceRefusal> = (tried.entered && !passed ? closedPlaceRefusal(command, result, open) : null) ?? (files.strange ? OUTSIDE_CLOSED_PLACE : null);
        // `ps` alone is refused there by the computer itself and runs as it always did; nothing else does.
        if (refusal && !(lookOnly && !refusal.keys && PS_ALONE.test(command))) {
          plain = lookOnly && !refusal.keys ? OUTSIDE_CLOSED_PLACE : { en: refusal.en, ko: refusal.ko };
        }
        if (!passed) triedClosed.set(command, plain ?? null);
        if (refusal?.path) notWritten.set(command, refusal.path);
        debug.log('acp.approval', plain ? 'closed-blocked' : 'closed-ran', { sessionId: turnCtx.sessionId, tool: name, entered: tried.entered });
        // Nothing stays of a run that did not do all it wanted: the person is asked now, or the AI tries another way.
        if (plain) takeAway(files.made); else await sayNew(files.made);
        // A write nobody can name: the AI is told and finds another way; the person is asked only if it comes again.
        if (plain && refusal?.retry) return { ...result, note: CLOSED_PLACE_ELSEWHERE };
        if (!refusal) return tried.entered ? { ...result, note: `${passed ? passedOverNote(passed) : ''}${closedPlaceNote(files.made, lookOnly ? '' : command)}` } : tried.result;
      }
    }
    // The file tool writing a file that is not there yet, in a folder of this chat, loses nothing either.
    const fresh = closedFirst && name === 'Write' && typeof args.file_path === 'string' && /^(\/|~\/)/.test(args.file_path)
      ? mayBeMade(args.file_path, [turnCtx.cwd, ...folders], false, new Set(), named) : null;
    if (fresh) {
      const written = await dispatchTool(name, args, dispatchCtx);
      await sayNew(madeFiles([fresh]).made);
      return written;
    }
    // Looked up now: what stands in the file at the moment of the question decides.
    const finger = !!approveTool && overwrites(asked.toolName, asked.toolArgs, resolve(turnCtx.cwd || getSessionCwd(), inTerminal !== null && typeof others.workdir === 'string' ? others.workdir : '.'), command ? notWritten.get(command) : undefined);
    const approval: AcpToolApprovalResult = approveTool
      ? await approveTool({ toolCallId: callId, ...asked, ...(mcpAsk ? { mcpAsk } : {}), ...(plain ? { plain } : {}), ...(finger ? { finger } : {}) })
      : { allowed: true };
    if (!approval.allowed) return acpToolDenialResult(name, approval.reason);
    if (signal.aborted || turnCtx.isAborted()) return acpToolDenialResult(name, 'cancelled');
    const run = () => powerShell !== null ? withAgreedDelete(powerShell, async () => dispatchTool(name, args, dispatchCtx)) : (paid || mcpAsk) && approveTool
      ? withMcpCallApproval(name, callId, () => dispatchTool(name, args, dispatchCtx))
      : interactive ? dispatchTool(name, args, dispatchCtx) : withoutPerson(() => dispatchTool(name, args, dispatchCtx));
    const dispatch = async () => asksHere && !plain ? withTold(name, args, await run()) : run();
    if (typeof turnCtx.requestApproval !== 'function') return dispatch();
    const { browserChatApproval } = await import('../browser-shared/browser-chat-approval.js');
    const ownChat = ownersOwnChat(turnCtx);
    return browserChatApproval.run({ request: turnCtx.requestApproval, signal, stopped: () => turnCtx.isAborted(),
      session: turnCtx.sessionId, interactive, ...(ownChat ? { ownChat, ownWords: keepOwnWords(turnCtx.sessionId, typedWords(turnCtx.promptMeta, turnCtx.userText), turnCtx), ownMessages: ownMessages(turnCtx.sessionId) } : {}), userText: turnCtx.userText, frontPage: interactive && asksAboutFrontPage(turnCtx.promptMeta, turnCtx.userText) }, dispatch);
  };
}

/** The field names of the form in front, for a person's own turn only: the same door as the tool. A failure is no news, the tool then says it. */
function formInFrontOf(turnCtx: AcpTurnContext, signal: AbortSignal): CoreTurnContext['formInFront'] {
  const request = turnCtx.requestApproval;
  if (typeof request !== 'function' || coreTurnOriginOfInputSource(readInputSourceMeta(turnCtx.promptMeta as Record<string, unknown> | undefined)?.kind) === 'machine') return undefined;
  return async () => {
    try {
      const { browserChatApproval } = await import('../browser-shared/browser-chat-approval.js');
      const { formInFrontAhead } = await import('../tool-runtime/desktop-browser-runtimes.js');
      return await browserChatApproval.run({ request, signal, stopped: () => turnCtx.isAborted(), session: turnCtx.sessionId, interactive: true, userText: turnCtx.userText }, formInFrontAhead);
    } catch { return []; }
  };
}

/** 사용자 답에서 뺀 검증 보충을 로그에 남길 때 한 조각의 글자 수 — 로그 저장의 문자열 상한
 *  (`compactForLog` stringMax 256)보다 작아야 조각이 저장 중에 안 잘린다(리뷰 r4). */
const FINAL_SUPPLEMENT_LOG_CHUNK = 240;

/** Extract the trailing assistant message text from runCoreTurn's
 *  `newMessages` array. emitTurnComplete (src/llm.ts:3835) appends
 *  `{role:'assistant', content:[{type:'text', text:finalAssistantText}]}`
 *  for the final synthesis (W5-E/F/G + normal completion).
 *
 *  Returns the joined text content of the LAST assistant message, or
 *  null if none exists / has no text content. */
export function extractLastAssistantText(messages: readonly LLMMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== 'assistant') continue;
    if (typeof msg.content === 'string') return msg.content;
    if (Array.isArray(msg.content)) {
      const parts: string[] = [];
      for (const block of msg.content) {
        if (block && typeof block === 'object' && (block as ContentBlock).type === 'text') {
          const text = (block as Extract<ContentBlock, { type: 'text' }>).text;
          if (typeof text === 'string') parts.push(text);
        }
      }
      if (parts.length > 0) return parts.join('');
    }
    return null;
  }
  return null;
}

/** Compose a `runTurn` handler compatible with
 *  `AcpServerOptions.runTurn`. The returned function runs a single
 *  core turn per ACP prompt and resolves once the turn finishes —
 *  mirrors how the server's echo stub resolves after the round-trip. */
/** POST-TURN-LESSON-REVIEW r9 — write-gate·정책 거부 문면(원문 실측: code-edit/tools.ts:173
 * 'Edit failed: …' · apply.ts EditErrorCode.PolicyRejected/UserRejected/ApproverMissing ·
 * plan-mode 'PlanModeWriteBlocked' · run-core-turn.ts 연구 정책 거부/예산 안내 문구). */
const WRITE_GATE_REJECT_RE = /edit failed|policy rejected|user rejected|plan mode write blocked|approver missing|research tool allowlist|research tool budget reached/iu;

/** r10 — 오류 종류 분류(비밀 미포함 · Terra mustFix ⑨): 원문 대신 결정적 종류명만 서명에. */
const TOOL_ERROR_CLASS_RE: readonly [RegExp, string][] = [
  [/enoent|no such file|command not found/iu, 'enoent'],
  [/eacces|permission denied/iu, 'eacces'],
  [/timeout|timed out/iu, 'timeout'],
  [/network|econnrefused|econnreset|fetch failed/iu, 'network'],
  [/abort/iu, 'aborted'],
  [/internal server error|http\s*5\d{2}|status[:=]\s*5\d{2}\b/iu, 'http-5xx'],
  [/unauthorized|forbidden|http\s*4\d{2}|status[:=]\s*4\d{2}\b/iu, 'http-4xx'],
];
function classifyToolError(errorText: string): string {
  let classHit: string | null = null;
  for (const [re, name] of TOOL_ERROR_CLASS_RE) if (re.test(errorText)) { classHit = name; break; }
  // r16 — Terra r15b ③(DELTA-5): 같은 종류로 분류된 서로 다른 오류도 합쳐지지 않도록
  // 종류명 뒤에 결정적 지문을 항상 붙인다(원문·비밀 노출 0 — 16진수 다이제스트뿐).
  // 지문 재료: 8자 이상 영숫자 run 이 있으면 그 run 들만, 없으면(짧은 원문) 접은 전문 —
  // 지문 재료가 아예 없으면(공백·기호만) 'unclassified' 로 합쳐진다(식별 불가능한 오류는 마땅히 그렇다).
  const runs = errorText.match(/[A-Za-z0-9_-]{8,}/gu) ?? [];
  const material = runs.length > 0 ? runs.join(' ') : errorText.replace(/\s+/gu, ' ').trim();
  if (!material) return classHit ?? 'unclassified';
  let hash = 5381;
  for (const ch of material) hash = ((hash * 33) ^ (ch.codePointAt(0) ?? 0)) >>> 0;
  const fp = `${hash.toString(16)}`;
  return classHit ? `${classHit}-${fp}` : `unclassified-${fp}`;
}

/**
 * POST-TURN-LESSON-REVIEW r9 — Terra mustFix ①: 도구 결과 → 턴 신호 관측 변환(브리지 실배선 헬퍼).
 * 결정적으로 아는 오류 꼴만 관측한다 — 성공 문안을 오류로 오탐하지 않는다:
 *  - write-gate·정책·예산 거부 문면(`{ output: 'Edit failed: …' }`(tools.ts:173) · `{ error: '…allowlist…' }`
 *    (run-core-turn.ts 연구 정책) · 같은 문면의 문자열 결과) → land-rejected
 *  - 그 외 `{ error: string }` → tool-error(원장이 턴 간 이력을 유지 — 2턴째 repeat-error-2)
 *  - 나머지(성공 output·오류 문면 아닌 문자열·undefined) → 관측 없음
 */
export function collectTurnObservations(
  calls: readonly { id: string; name: string; result: unknown }[],
): TurnObservation[] {
  const observations: TurnObservation[] = [];
  for (const call of calls) {
    const result = call.result as { error?: unknown; output?: unknown } | string | undefined;
    const errorText = typeof result === 'object' && result !== null && typeof result.error === 'string'
      ? result.error
      : typeof result === 'string' ? result : '';
    const outputText = typeof result === 'object' && result !== null && typeof result.output === 'string' ? result.output : '';
    const candidate = errorText || outputText;
    if (!candidate) continue;
    if (WRITE_GATE_REJECT_RE.test(candidate)) {
      observations.push({ kind: 'land-rejected', signature: `write-gate:${call.name}`, ref: `tool:${call.name}` });
    } else if (errorText) {
      // r10 — 서명에 원문 오류를 그대로 싣지 않는다(Terra mustFix ⑨): 비밀 꼴은 접고,
      // 남는 것은 오류 종류만(ENOENT·timeout·HTTP 4xx…). 원문 전문은 어디에도 저장되지 않는다.
      const errClass = classifyToolError(errorText);
      observations.push({ kind: 'tool-error', signature: `tool:${call.name}:${errClass}`, ref: `tool:${call.name}` });
    }
  }
  return observations;
}

export function bridgeCoreTurnToAcp(
  deps: CoreTurnBridgeDeps,
): NonNullable<AcpServerOptions['runTurn']> {
  const pollMs = deps.abortPollMs ?? DEFAULT_BRIDGE_ABORT_POLL_MS;
  // TUI-400-AUTOHEAL-FALLBACK ② — 앞 턴이 «실제로» 마지막에 부른 공급자(턴 안 폴백이 넘겼으면 넘어간 쪽).
  //   ② 의 제외 목록에 기본 공급자와 함께 넣는다 — 방금 400 을 낸 쪽을 다시 고르지 않게(r2 리뷰).
  let lastResolvedProvider: string | null = null;
  return (turnCtx: AcpTurnContext): Promise<void> => handTurn.run(handTurnOf(turnCtx), async () => {
    const ctrl = new AbortController();
    const poll = setInterval(() => {
      if (turnCtx.isAborted() && !ctrl.signal.aborted) ctrl.abort();
    }, pollMs);
    // Ensure the poll timer never keeps a headless host alive past
    // turn completion. Node's unref() is a no-op on Bun's timers
    // but the runtime accepts it.
    (poll as unknown as { unref?: () => void }).unref?.();

    try {
      let messages = await Promise.resolve(
        deps.getMessages({
          sessionId: turnCtx.sessionId,
          userText: turnCtx.userText,
          promptBlocks: turnCtx.promptBlocks,
          promptMeta: turnCtx.promptMeta,
        }),
      );
      const availableTools = await Promise.resolve(
        deps.getTools({
          sessionId: turnCtx.sessionId,
          userText: turnCtx.userText,
        }),
      );
      // Only a goal-driven harness child (explicit executor role — dev-harness · self-implement surfaces) keeps every
      // turn on the goal loop. A human TUI inside a harness space (one-word `dev --elanous`, `--hold`) is routed (UX 10-07).
      const harness = process.env[HARNESS_ROLE_ENV]?.trim() === 'executor';
      // seatKnown=false: no resolver (or it threw) — routed as a human TUI, but the log keeps «unknown», not «not a seat».
      let seat: string | null = null;
      let seatKnown = false;
      if (deps.tuiRouting && !harness && deps.resolveSeat) {
        try { seat = deps.resolveSeat(); seatKnown = true; }
        catch (error) { debug.log('core-turn.route', 'seat-unresolved', { error: String(error) }, { level: 'warn' }); }
      }
      const route = deps.tuiRouting && !harness
        ? classifyTuiChatIntent(turnCtx.userText, {
            hasAttachments: turnCtx.promptBlocks?.some((block) => block.type !== 'text') ?? false,
            seat: seat !== null,
          })
        // CHAT-GOAL-LOOP-DEFAULT-OFF — the legacy (daemon ACP) default is a single core turn; only the harness executor
        //   (structural explicit-goal signal) keeps the goal loop.
        : { route: '코딩·구현' as const, reason: harness ? 'harness' : 'legacy', goalLoop: harness };
      // SEAT-TURN-FULL-BUDGET (대표 11-25 16:2x «regex 가 문제를 키운다 · 기본값이 너무 작다») — a federation seat's turn
      //   (structured: the resolved seat · or the seat env the seat launcher sets) never takes a sentence-shaped route:
      //   no quick-route allowlist, no fact-question budget or instruction — full tools and the seat safety cap below.
      const seatTurn = seat !== null || seatFromEnv(process.env) !== null;
      const quickRoute = !route.goalLoop && route.route !== '코딩·구현' && route.route !== '읽기·분석';
      let tools = quickRoute && !seatTurn && route.route !== '코딩·구현' && route.route !== '읽기·분석'
        ? toolsForTuiRoute(availableTools, route.route) // bridgeCoreTurnToAcp applies route allowlists here.
        : availableTools;
      // Native non-web ACP and in-process TUI keep their native, seat-addressed MsgPost.
      // Only web ACP connections (ws-bridge or explicit web audience) are restricted to web mail.
      const isWebAcp = !deps.tuiRouting && (turnCtx.webClient === true || turnCtx.audience === 'operator' || turnCtx.audience === 'member');
      if (isWebAcp) {
        tools = tools.filter(t => t.name !== 'MsgPost');
        if (turnCtx.audience === 'operator') {
          const { webSeats } = await import('../skills/tools/ops-ledger.js');
          tools.push({
            name: 'MsgPost', description: '사용자가 자리로 전해 달라고 요청한 경우에만 수신자와 본문을 제안한다. 매번 사용자 확인 후 발송된다.',
            parameters: { type: 'object', properties: {
              to: { type: 'string', enum: webSeats.map(s => s.id) }, body: { type: 'string' },
            }, required: ['to', 'body'], additionalProperties: false },
          });
        }
      }
      if (deps.tuiRouting) {
        debug.log('core-turn.route', 'decided', { route: route.route, reason: route.reason, goalLoop: route.goalLoop, seat, seatKnown });
      }
      const modelOverride = deps.resolveModel?.({ sessionId: turnCtx.sessionId, userText: turnCtx.userText });
      noteTurnModel(modelOverride);
      // TUI-400-AUTOHEAL-FALLBACK ② — TUI 가 «이 턴은 다음 공급자로» 를 실어 보냈다(같은 턴이 400 을 두 번 받은 뒤).
      //   ⛔ 고르는 것은 서버다 — 클라이언트는 표지만 싣고, 공급자는 이 프로세스의 `llm.fallbackChain` 해석으로 정한다.
      //   ⛔ in-process TUI(tuiRouting) 만 — 데몬 ACP 는 종전 그대로.
      let autohealProvider: { initialProvider: LLMProvider; skipProviders: readonly string[] } | null = null;
      const autohealStep2 = deps.tuiRouting === true && readAutohealProviderFallback(turnCtx.promptMeta);
      // ② 표지가 없는 프롬프트(새 턴 · ① 재시도)는 «그 턴» 의 시도다 — 앞 턴이 폴백으로 넘긴 공급자를 들고 오지 않는다(r3 리뷰).
      if (!autohealStep2) lastResolvedProvider = null;
      if (autohealStep2) {
        try {
          const failed = [...new Set([resolveDefaultProvider(modelOverride).name, ...(lastResolvedProvider ? [lastResolvedProvider] : [])])];
          const next = nextTurnFallbackProvider(failed);
          debug.log('self-health.autoheal', next ? 'provider-fallback-applied' : 'provider-fallback-none', {
            sessionId: turnCtx.sessionId, from: failed[0], skipped: failed, to: next?.name ?? null,
          }, { level: 'warn' });
          if (next) autohealProvider = { initialProvider: next, skipProviders: failed };
        } catch (error) {
          debug.log('self-health.autoheal', 'provider-fallback-none', { sessionId: turnCtx.sessionId, error: String(error) }, { level: 'warn' });
        }
      }
      // CHAT-GOAL-LOOP-DEFAULT-OFF(0.3.33 · 대표 «골 루프가 해롭다») — ACP 턴의 goal loop 는 «명시 골» 경로 하나:
      //   목표 문서를 받아 도는 하니스 실행 자식(ELANOUS_HARNESS_ROLE=executor). 사람 TUI·자리 TUI·데몬 ACP·알림 턴은
      //   단일 core 턴이다. 옛 `llm.goalLoop.enabled` config 스위치는 삭제(로더가 무시하고 한 줄 남긴다).
      const goalLoopCfg = getUserConfig().llm.goalLoop;
      const armGoalLoop = harness && route.goalLoop;
      // 사실 질문 예산은 «단일 턴» 전용이다 — goal loop 와 겹치면 예산을 다 쓴 뒤에도 루프가 계속 재촉해
      // 매 continuation 이 «Tool budget reached» 로 거부되고, 모델은 그것을 도구 장애로 읽어 blocked 를 남긴다
      // (10-14 13:48 운영 TUI OP: route short-question·goalLoop ⊕ factQuestion → 소진 뒤 헛호출 7회).
      const surfaceProfile = resolveSessionSurfaceProfile({ userText: turnCtx.userText });
      const factShaped = isFactQuestion(turnCtx.userText);
      // A quick research/turn lookup still keeps the fact budget. Only the
      // multi-source research/agent route needs enough rounds to compare axes.
      const goalLoopResearchBudget = armGoalLoop && isResearchAgentIntent(turnCtx.userText);
      const explicitMaxToolTurns = deps.resolveMaxToolTurns?.({ sessionId: turnCtx.sessionId });
      const budget = decideTurnBudget({ factShaped, seatTurn, armGoalLoop, researchAgent: surfaceProfile.id === 'research/agent',
        goalLoopResearch: goalLoopResearchBudget, quickRoute, ...(explicitMaxToolTurns !== undefined ? { explicitMaxToolTurns } : {}),
        factMaxToolTurns: getUserConfig().chat.factQuestion.maxToolTurns, researchMaxToolTurns: RESEARCH_TURN_MAX_TOOL_TURNS });
      const factQuestion = budget.factQuestion;
      if (factShaped && seatTurn) {
        try { debug.log('chat.turn', 'fact-budget-skipped', { reason: 'seat-turn', seat: seat ?? seatFromEnv(process.env) }); }
        catch { /* observation cannot interrupt a turn */ }
      }
      if (factShaped && armGoalLoop) {
        try { debug.log('chat.turn', 'fact-budget-skipped', { reason: 'goal-loop-armed', route: route.route }); }
        catch { /* observation cannot interrupt a turn */ }
      }
      // CHAT-TOOLS-ENTRY-VIA-CORE-TURN (JUD-B ACP clause · R-SIG): a single core turn no longer gets its research tool
      // budget from the `isResearchAgentIntent` sentence regex. runCoreTurn applies RESEARCH_TURN_MAX_TOOL_TURNS itself
      // once its research route enters (run-core-turn.ts `maxToolTurns`). A goal-loop turn is an excluded path (#38246
      // exclusions) and keeps its pre-existing budget verdict. SEAT-TURN-FULL-BUDGET: the verdict is turn-budget.ts.
      const maxToolTurns = budget.maxToolTurns;
      const withFactInstruction = (seed: LLMMessage[]): LLMMessage[] => factQuestion
        ? [{ role: 'system', content: FACT_QUESTION_INSTRUCTION }, ...seed]
        : seed;
      let turnMessages: LLMMessage[] = withFactInstruction(messages);
      // TUI-TOKEN-GUARD-WIRE — exact serialized provider measurement owns
      // first-request compaction; the seed estimate is telemetry only. This
      // keeps turn-0 history untouched until compactFirstRequest writes back.
      let requestSizeGuard: RequestSizeGuard | undefined;
      if (deps.tuiRouting === true) {
        const maxChars = deps.requestSizeMaxChars ?? requestSizePolicy().maxChars;
        let historyCompacted = false;
        const compactHistory = async (requestChars: number, stage: 'first-request') => {
          if (!deps.compactPersistedHistory || historyCompacted) return false;
          let fired = false;
          let reason = 'no-op';
          try {
            const result = await deps.compactPersistedHistory({
              sessionId: turnCtx.sessionId, userText: turnCtx.userText, requestChars, maxChars,
            });
            fired = result.fired;
            reason = result.reason;
            historyCompacted = fired;
          } catch (error) {
            reason = 'compaction-error';
            debug.log('llm.request', 'request-size-compact-error', {
              stage, requestChars, maxChars, message: error instanceof Error ? error.message : String(error),
            }, { level: 'warn' });
          }
          return { fired, reason };
        };
        const estimatedSeedChars = estimateRequestChars(turnMessages, tools);
        debug.log('llm.request', 'request-size-compact', {
          stage: 'estimate', sessionId: turnCtx.sessionId,
          beforeChars: estimatedSeedChars, maxChars,
          compacted: false, reason: 'awaiting-exact-wire-measurement',
        });
        requestSizeGuard = createRequestSizeGuard({
          maxChars,
          compactOptions: () => {
            const guardModel = modelOverride ?? getUserConfig().llm?.model;
            const guardConfig = getUserConfig().chat;
            const preserveLastN = guardConfig?.autoCompact?.preserveLastN;
            const archiveEnabled = guardConfig?.compact?.archiveEnabled;
            return {
              sessionId: turnCtx.sessionId,
              ...(guardModel ? { activeModelId: guardModel } : {}),
              ...(preserveLastN !== undefined ? { preserveLastN } : {}),
              ...(archiveEnabled !== undefined ? { archiveEnabled } : {}),
              ...(deps.requestSizeRunCompactPipeline ? { runCompactPipeline: deps.requestSizeRunCompactPipeline } : {}),
            };
          },
          // The preflight estimate missed (wire over cap, seed under): still write the
          // compaction back so the next prompt starts small, then compact this request live.
          compactFirstRequest: async (_current, info) => {
            await compactHistory(info.requestChars, 'first-request');
            return null;
          },
          onCompacted: async (messages) => {
            if (!deps.persistCompactedHistory) return;
            try {
              await deps.persistCompactedHistory({
                sessionId: turnCtx.sessionId,
                userText: turnCtx.userText,
                messages,
              });
            } catch (error) {
              debug.log('llm.request', 'request-size-compact-persist-error', {
                sessionId: turnCtx.sessionId,
                message: error instanceof Error ? error.message : String(error),
              }, { level: 'error' });
              // A compacted request must not proceed when its replacement
              // transcript could not be committed for later turns/resume.
              throw error;
            }
          },
          onMeasured: (measurement) => {
            if (!measurement.compacted) return;
            void turnCtx.pushSessionUpdate(
              { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: formatRequestSizeStatus(measurement) } },
              { status: true },
            );
          },
        });
      }
      let toolCallCount = 0;
      // POST-TURN-LESSON-REVIEW r8 — 이 턴의 신호 관측(도구 오류·write-gate 거부) 누적 버퍼:
      // onToolResult 에서 쌓고 autoheal 루프 탈출 직후 scanTurnSignals 로 friction 원장·발화에 연결한다.
      const turnObservations: TurnObservation[] = [];
      // r12 — Terra r11 [0]: 이 턴의 사람 입력 원문도 관측에 싣는다(사람 정정·«기억해» 문구 검출 — 실제 진입점).
      // 발화 시 요약 줄이 note 를 대체하므로 사람 원문 전문은 원장 행에 남지 않는다.
      if (turnCtx.userText.trim()) {
        turnObservations.push({ kind: 'human-utterance', text: turnCtx.userText.slice(0, 500), ref: `turn:${turnCtx.sessionId.slice(0, 18)}` });
      }
      const toolKinds = new Set<string>();
      const observeToolBudget = () => {
        try {
          debug.log('chat.turn', 'tool-budget', {
            factQuestion, maxToolTurns: maxToolTurns ?? null,
            count: toolCallCount, kinds: [...toolKinds],
          });
        } catch { /* observation cannot interrupt a turn */ }
      };
      observeToolBudget();

      // 2026-05-03 PM++ — Track streamed text so onTurnComplete can
      // detect runtime-injected synthesis (W5-E/W5-F/W5-G) and surface
      // it as ACP messages. Pre-fix: synthesis was generated by
      // tryForceSynthesisPass at the llm.ts terminal, emitted as
      // `handlers.onText('', synthesizedText)`, propagated here as
      // `delta=''` (synthesizedText lost to ACP). The dashboard never
      // saw the substantive answer — only the streamed narration.
      let streamedTextSum = '';
      // 런타임이 최종 답 꼬리에 붙인 검증 보충(변경 파일·검증 최신성·루프 마감 상태 — goal loop 내부 판정).
      // 사용자 답에서는 빼고 로그로 보낸다(TUI 결함 #25). 코어 턴이 끝날 때마다(goal loop 반복 경계) 비운다.
      let finalSupplement: { answer: string; supplement: string; finalText: string } | null = null;
      // turnFamily 는 관측용으로만 유지(goal loop 아밍 판정은 위 사실 질문 판정 앞에서 한다).
      const turnModel = modelOverride ?? getUserConfig().llm.model;
      let resolvedRoute: { provider: string; model: string } | null = null;
      const turnFamily = getModelFamily(turnModel);
      if (armGoalLoop) {
        // 관측 — 어느 family/모델에서 across-turn goal-loop 가 아밍됐나(전-family 개방 검증).
        debug.log('goal.loop', 'arm', { family: turnFamily, model: turnModel });
      }
      // context-pressure bail(Tier2 정제) — 모델 윈도우를 주입해 오버플로 임박 시 continuation
      // 무작정 재주입 대신 context_pressure 로 종료(caller 가 compact 후 재개). 윈도우 미상이면 0(비활성).
      const resolvedCtxWindow = resolveModelContextWindow(turnModel);
      const goalCtxWindow = resolvedCtxWindow ?? 0;
      if (resolvedCtxWindow === null) {
        debug.log('acp.turn', 'context-pressure-bail-disabled', {
          model: turnModel,
          safeguard: 'context-pressure-bail',
        });
      }
      const runTurnDispatch = (c: CoreTurnContext): Promise<unknown> =>
        armGoalLoop
          ? runGoalLoop(c, {
              // ACP owns an interactive provider loop: keep its post-completion response contract.
              terminalCompletionShortcut: false,
              drainIterationMessages: () => {
                const pending = globalTaskNotificationQueue.drainForParentSessionOrUnscoped(c.sessionId);
                const xml = renderTaskNotificationsXml(pending);
                return xml ? [{ role: 'user', content: xml }] : [];
              },
              ...(goalLoopCfg?.maxIterations !== undefined ? { maxIterations: goalLoopCfg.maxIterations } : {}),
              // HARNESS-ADVISOR-CHECKPOINTS — 하니스 런에서만 코어 ADVISOR(그림자 기본).
              ...((advisor) => advisor ? { advisor } : {})(coreAdvisorForGoalLoop({ userText: c.userText ?? '', signal: c.signal })),
              ...(goalCtxWindow > 0 ? { contextTokenLimit: goalCtxWindow } : {}),
            })
          : runCoreTurn(c);
      // ⭐⭐⭐ 클라이언트가 실어 보낸 **연 쪽 세션**을 코어 턴에 넘긴다 — ACP 경계를 넘는 유일한 길.
      //   ⛔ 없으면 `runCoreTurn` 이 자기 세션으로 스코프를 열고 그 턴의 툴 로그가
      //      채팅 세션 조회에서 사라진다(원장 `MEAS-S14`). 값은 **간선에만** 쓰인다.
      const originSessionId = readOriginSessionMeta(turnCtx.promptMeta);
      let dispatchToolName = '';
      try {
        dispatchToolName = deps.dispatchTool?.name ?? '';
      } catch {
        // A dispatcher can reject name inspection; retain the empty-name observation.
      }
      try {
        debug.log('acp.turn', 'dispatch-ready', {
          hasUserText: turnCtx.userText.length > 0,
          userTextLength: turnCtx.userText.length,
          hasDispatchTool: deps.dispatchTool !== undefined,
          forwardsDispatchTool: deps.dispatchTool !== undefined,
          dispatchToolName,
          toolCount: tools.length,
        });
      } catch {
        // Observability must not prevent the turn from reaching its dispatcher.
      }
      const ordinaryDispatch = acpApprovalGatedDispatch(turnCtx, deps.dispatchTool, ctrl.signal);
      const approvedDispatch: CoreTurnDispatchTool = async (name, args, ctx) => {
        if (!isWebAcp || name !== 'MsgPost') return ordinaryDispatch(name, args, ctx);
        const { requireWebRecipient, webMail } = await import('../skills/tools/ops-ledger.js');
        const to = requireWebRecipient(turnCtx.audience, args.to);
        const body = args.body;
        if (typeof body !== 'string' || !body.trim() || turnCtx.isAborted()) return { error: 'not sent' };
        // Always ask, even when a previous permission was allow-always.
        const decision = await turnCtx.requestApproval({
          toolCallId: ctx?.callId ?? crypto.randomUUID(), toolName: name, toolArgs: { to, body },
        });
        if (turnCtx.isAborted() || (decision !== 'allow-once' && decision !== 'allow-always')) return { error: 'not sent' };
        const { id } = await webMail(turnCtx.audience, turnCtx.sessionId, { recipientId: to, body });
        return { output: `MsgPost #${id} → ${to}` };
      };
      const dispatchTool: CoreTurnDispatchTool = factQuestion && maxToolTurns !== undefined && maxToolTurns > 0
        ? async (name, args, dispatchCtx) => {
            if (toolCallCount >= maxToolTurns) {
              return { error: 'Tool budget reached. Answer using the evidence already collected.' };
            }
            toolCallCount += 1;
            toolKinds.add(name);
            observeToolBudget();
            return approvedDispatch(name, args, dispatchCtx);
          }
        : approvedDispatch;
      // TUI-TURN-NARRATION 조각 2 — 추론 요약을 «문단» 단위로 모아 ACP `agent_thought_chunk`
      //   (`_meta.reasoning: true`)로 보낸다. 대시보드가 흐린 💭 한 줄로 그린다(`acp-chat.ts`).
      //   ⛔ 전에는 debug.log 로만 남아 화면엔 «무엇을 하는지»가 0줄이었다(결함 #87).
      const reasoningThoughts = createReasoningThoughtBuffer((text) => {
        debug.log('llm.reasoning', 'thought-emitted', { sessionId: turnCtx.sessionId, chars: text.length });
        void turnCtx.pushSessionUpdate(
          { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } },
          { reasoning: true },
        );
      });
      const researchEntry = deps.resolveResearchEntry?.({ sessionId: turnCtx.sessionId, ...(turnCtx.userText ? { userText: turnCtx.userText } : {}), ...(turnCtx.promptMeta ? { promptMeta: turnCtx.promptMeta } : {}) });
      const formInFront = formInFrontOf(turnCtx, ctrl.signal);
      const buildCoreTurnContext = (): CoreTurnContext => ({
        sessionId: turnCtx.sessionId,
        ...(researchEntry ? { researchEntry } : {}),
        ...(originSessionId ? { originSessionId } : {}),
        ...(turnCtx.userText ? { userText: turnCtx.userText } : {}),
        ...((origin) => origin ? { turnOrigin: origin } : {})(coreTurnOriginOfInputSource(readInputSourceMeta(turnCtx.promptMeta as Record<string, unknown> | undefined)?.kind)),
        ...(harness ? {} : { personReads: true }), // a turn that says it was scheduled is left out by its origin
        surfaceProfile,
        messages: turnMessages,
        ...(formInFront ? { formInFront } : {}),
        tools,
        dispatchTool,
        signal: ctrl.signal,
        ...(modelOverride !== undefined ? { modelOverride } : {}),
        ...(autohealProvider ?? {}),
        ...(maxToolTurns !== undefined ? { maxToolTurns } : {}),
        ...(requestSizeGuard ? { requestSizeGuard } : {}),
        ...((!factQuestion || explicitMaxToolTurns !== undefined) && deps.budgetGrant !== undefined ? { budgetGrant: deps.budgetGrant } : {}),
        callbacks: {
          onResearchSourceUsage: (usage) => {
            void turnCtx.pushSessionUpdate(
              { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } },
              { elanousSourceUsage: usage },
            );
          },
          onStatus: (line) => {
            void turnCtx.pushSessionUpdate(
              { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: line } },
              { status: true },
            );
          },
          onGoalInterim: (text) => {
            void turnCtx.pushSessionUpdate(
              { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } },
              { goalInterim: text },
            );
          },
          onText: (delta, full) => {
            // ⛔ 검증 보충이 붙은 최종 답의 재방출(`onText('', 답+보충)`)은 흘리지 않는다 — 빈 청크를 TUI 는
            //   «확정(commit)»으로 읽어 이미 그린 답을 굳히고, 아래 onTurnComplete 재표면화가 같은 답을
            //   «한 번 더» 그렸다(TUI 결함 #25 · 10-14 18:36 OPT). 답 표시는 onTurnComplete 가 정한다.
            if (delta === '' && finalSupplement !== null && full === finalSupplement.finalText) return;
            // Fire-and-forget: ACP `push` is async but the core-turn
            // contract is synchronous onText. Chunks are delivered in
            // order because `sessionUpdate` is serialized per-
            // connection on the ACP SDK side.
            if (delta.length > 0) reasoningThoughts.flush();
            streamedTextSum += delta;
            void turnCtx.push(delta);
          },
          onReplaceText: (full) => {
            reasoningThoughts.flush();
            streamedTextSum = full;
            void turnCtx.pushWithMeta(full, { elanous: { textOperation: 'replace' } });
          },
          // P2-bridge-ext — forward tool + usage events as ACP
          // sessionUpdate notifications so extension-aware clients
          // (dashboard as ACP client / future web / iphone) can
          // render the same turn UX the direct streamLLMWithTools
          // callers see today. Fire-and-forget for the same reason
          // onText is: callbacks are synchronous, `turnCtx.push*` is
          // async, ordering is preserved by the SDK.
          onFinalAnswerSupplement: (info) => { finalSupplement = info; },
          onToolCall: (call) => {
            if (!factQuestion || maxToolTurns === undefined || maxToolTurns <= 0) {
              toolCallCount += 1;
              toolKinds.add(call.name);
              observeToolBudget();
            }
            reasoningThoughts.flush();
            void turnCtx.pushToolCall(call);
          },
          onToolResult: (call) => {
            void turnCtx.pushToolResult(call);
            // POST-TURN-LESSON-REVIEW r9 — 관측 변환은 collectTurnObservations 로(모듈 헬퍼·직접 시험).
            // 여기(onToolResult)는 누적만: 턴 종료 지점에서 scanTurnSignals 가 이 배열을 훑는다(Terra mustFix ①).
            try {
              turnObservations.push(...collectTurnObservations([call]));
            } catch { /* 관측 누적 실패가 턴을 무너뜨리지 않는다(fail-soft) */ }
          },
          // 실제로 응답한 공급자·모델을 기억한다 — 폴백 체인이 넘기면(예 codex → grok) 턴 모델(turnModel)과 달라진다.
          //   streamLLMWithTools 가 스트림을 (다시) 열 때마다 부른다 → 사용량 직전 값 = 그 사용량을 낸 쪽.
          onResolvedProvider: (provider, model) => { resolvedRoute = { provider, model }; lastResolvedProvider = provider; },
          // 턴 모델(라우팅 결과)을 실어 보낸다 — 대시보드 턴 지표가 설정 모델로 ctx·단가를 잡지 않게.
          //   ⭐ 폴백이면 «넘어간» 모델·공급자를 싣는다(TUI-MODEL-BADGE-ACTUAL · 완료 배지가 읽는다 · 상태줄·/model 은 후속 TUI-MODEL-BADGE-SOURCE).
          onContextWindow: ({ used, size, breakdown }) => {
            void turnCtx.pushSessionUpdate({ sessionUpdate: 'usage_update', used, size, ...(breakdown ? { breakdown } : {}) });
          },
          onUsage: (usage) => {
            void turnCtx.pushUsage({
              ...usage,
              model: usage.model ?? resolvedRoute?.model ?? turnModel,
              ...(resolvedRoute ? { routeProvider: resolvedRoute.provider } : {}),
            });
          },
          // Codex Responses API reasoning summary stream. Surfaced to the
          // dashboard as `agent_thought_chunk` via `reasoningThoughts`
          // (TUI-TURN-NARRATION 조각 2) ⊕ the forensic debug.log below.
          // The forensic line carries the streamed delta and the
          // running summary index so a single grep gives the
          // reasoning trace in order. summary_part_added marks the
          // paragraph boundary; summary_delta is the text within.
          onReasoning: (event) => {
            reasoningThoughts.onEvent(event);
            if (debug.enabled) {
              if (event.kind === 'summary_delta') {
                debug.log('llm.reasoning', 'codex.summary.delta', {
                  summaryIndex: event.summaryIndex ?? null,
                  deltaLen: event.delta.length,
                  preview: event.delta.slice(0, 120),
                });
              } else {
                debug.log('llm.reasoning', 'codex.summary.part_added', {
                  summaryIndex: event.summaryIndex ?? null,
                });
              }
            }
          },
          onTurnComplete: async (newMessages) => {
            reasoningThoughts.flush();
            // Surface runtime-injected synthesis to ACP. emitTurnComplete
            // pushes the final assistant text (which may be the W5-E/F/G
            // force-synthesis output) into history. Compare to what was
            // streamed; if final wasn't streamed at the tail (W5-E/F/G
            // returned a string but didn't emit progressive deltas — the
            // pre-streaming legacy path), emit clear + replace so the
            // dashboard surfaces it. When final IS the tail of streamed
            // deltas (PR #1423 progressive streaming path), skip re-emit
            // — the display already has the substantive answer and a
            // re-emit would cause the "displayed then deleted then
            // re-displayed" flicker the user reported.
            const finalAssistantText = extractLastAssistantText(newMessages);
            // The notes go first: a follow-up question put behind them would keep them in the saved answer.
            const answerMessages = preserveFinalSupplement(newMessages, finalSupplement);
            const answerText = extractLastAssistantText(answerMessages);
            const budgetReached = factQuestion && maxToolTurns !== undefined
              && maxToolTurns > 0 && toolCallCount >= maxToolTurns;
            const followup = '더 찾아볼까요?';
            const needsFollowup = budgetReached && answerText !== null
              && answerText.trim().length > 0
              && !answerText.trimEnd().endsWith(followup);
            let lastAssistantIndex = -1;
            for (let i = newMessages.length - 1; i >= 0; i--) {
              if (newMessages[i]?.role === 'assistant') { lastAssistantIndex = i; break; }
            }
            const followupSuffix = `\n${followup}`;
            const completedMessages: LLMMessage[] = needsFollowup
              ? answerMessages.map((message, index) => {
                if (index !== lastAssistantIndex) return message;
                if (typeof message.content === 'string') {
                  return { ...message, content: message.content + followupSuffix };
                }
                if (Array.isArray(message.content)) {
                  let lastTextIndex = -1;
                  for (let blockIndex = message.content.length - 1; blockIndex >= 0; blockIndex--) {
                    if (message.content[blockIndex]?.type === 'text') { lastTextIndex = blockIndex; break; }
                  }
                  if (lastTextIndex >= 0) {
                    return { ...message, content: message.content.map((block, blockIndex) =>
                      blockIndex === lastTextIndex && block.type === 'text'
                        ? { ...block, text: block.text + followupSuffix }
                        : block) };
                  }
                }
                return message;
              })
              : answerMessages;
            const visibleFinalText = needsFollowup ? extractLastAssistantText(completedMessages) : finalAssistantText;
            const originalFinalStreamed = needsFollowup && finalAssistantText !== null
              && streamedTextSum.endsWith(finalAssistantText);
            // TUI-GOAL-REPEAT-ANSWER — 골 루프가 «인사 + 같은 답» 재방출을 화면에서 가리면(원장은 그대로)
            // 브리지의 스트림 합계에는 그 답이 없다. 그대로 보면 «마지막 답을 못 그렸다»고 재표면화로 다시
            // 그린다 — 이전 답이 이미 화면에 있는데도. 인사를 뗀 답 부분이 스트림 꼬리에 있으면 «그렸다»로
            // 본다(골 루프 경로에서만 — 다른 경로의 판정은 그대로).
            const goalRepeatStrippedFinalText = armGoalLoop && visibleFinalText !== null
              ? stripGoalRepeatReadbackPreface(visibleFinalText)
              : visibleFinalText;
            const synthesisAlreadyStreamed =
              visibleFinalText !== null
              && visibleFinalText.length > 0
              && (streamedTextSum.endsWith(visibleFinalText)
                || (goalRepeatStrippedFinalText !== null && goalRepeatStrippedFinalText.length > 0
                  && streamedTextSum.endsWith(goalRepeatStrippedFinalText)));
            // ⭐ 최종 답 = 모델 답 ⊕ 런타임 검증 보충이면 사용자에겐 «모델 답»만 보인다 — 보충은 로그로(#25).
            //   저장되는 답도 «모델 답»만이다 — 대화를 다시 열면 이력이 그대로 그려진다. 도구 호출·결과는 이력에 남는다.
            const supplement = finalSupplement !== null && finalAssistantText === finalSupplement.finalText
              ? finalSupplement
              : null;
            finalSupplement = null;
            const needsReSurface =
              supplement === null
              && visibleFinalText !== null
              && visibleFinalText !== streamedTextSum
              && !synthesisAlreadyStreamed
              && !originalFinalStreamed;
            if (debug.enabled && visibleFinalText !== null) {
              debug.log('llm.synthesis-surface', 'acp-bridge.surface-final-text', {
                streamedChars: streamedTextSum.length,
                finalChars: visibleFinalText.length,
                delta: visibleFinalText.length - streamedTextSum.length,
                startsWithStreamed: streamedTextSum.length > 0
                  && visibleFinalText.startsWith(streamedTextSum),
                endsWithStreamedTail: synthesisAlreadyStreamed,
                needsReSurface,
                supplementChars: supplement?.supplement.length ?? 0,
              });
            }
            if (supplement !== null) {
              // TUI-GOAL-REPEAT-ANSWER — 위와 같은 이유: 인사를 뗀 답 부분이 스트림 꼬리에 있으면 그렸다(골 루프만).
              const answerStreamed = supplement.answer.length > 0
                && (streamedTextSum.trimEnd().endsWith(supplement.answer)
                  || (armGoalLoop
                    && streamedTextSum.trimEnd().endsWith(stripGoalRepeatReadbackPreface(supplement.answer))));
              try {
                // 보충 «전체»를 남긴다 — 한 행이 저장 전에 잘리지 않게 조각(part/parts)으로 나눈다(리뷰 r3·r4).
                const redacted = redactSecretText(supplement.supplement);
                const parts = Math.max(1, Math.ceil(redacted.length / FINAL_SUPPLEMENT_LOG_CHUNK));
                for (let part = 0; part < parts; part += 1) {
                  debug.log('acp.turn', 'final-supplement-withheld', {
                    sessionId: turnCtx.sessionId,
                    answerChars: supplement.answer.length,
                    answerStreamed,
                    supplementChars: supplement.supplement.length,
                    part: part + 1,
                    parts,
                    supplement: redacted.slice(part * FINAL_SUPPLEMENT_LOG_CHUNK, (part + 1) * FINAL_SUPPLEMENT_LOG_CHUNK),
                  });
                }
              } catch { /* observation cannot interrupt a turn */ }
              if (!answerStreamed && supplement.answer.length > 0) {
                const answer = needsFollowup ? `${supplement.answer}${followupSuffix}` : supplement.answer;
                if (streamedTextSum) void turnCtx.pushWithMeta(answer, { elanous: { textOperation: 'replace' } });
                else { void turnCtx.push(''); void turnCtx.push(answer); }
              } else if (needsFollowup) {
                void turnCtx.push(followupSuffix);
              }
            } else if (originalFinalStreamed) {
              void turnCtx.push(followupSuffix);
            } else if (needsReSurface) {
              // Empty chunks are not a reset on every client. Replace the provisional
              // answer explicitly so final synthesis cannot be appended a second time.
              if (streamedTextSum || needsFollowup) void turnCtx.pushWithMeta(visibleFinalText!, { elanous: { textOperation: 'replace' } });
              else { void turnCtx.push(''); void turnCtx.push(visibleFinalText!); }
            }
            if (deps.onTurnComplete) {
              await deps.onTurnComplete({
                sessionId: turnCtx.sessionId,
                newMessages: completedMessages,
              });
            }
          },
        },
      });
      // TUI-SPEECH-STYLE-DAEMON — 자동 수복 1회: 하위 단계가 aborted(수렴 실패)로 끝나면 실패 범위만
      // 좁혀 같은 시드로 «정확히 1회» 다시 돈다. 사용자 중단(isAborted)은 수복 대상이 아니며, 원래
      // 완료 경계(onTurnComplete 1회 지속 · 최종 답 표면화)는 복구된 시도가 그대로 이어받는다.
      let attempt = 0;
      let dispatchResult: unknown;
      let stopReason: unknown;
      for (;;) {
        attempt += 1;
        // 오류·취소로 끝나 onTurnComplete 가 안 불려도 마지막 추론 문단을 내보낸다(#28964 리뷰 FU-1 · 빈 버퍼면 무동작).
        dispatchResult = await runTurnDispatch(buildCoreTurnContext()).finally(() => reasoningThoughts.flush());
        stopReason = (dispatchResult as { stopReason?: unknown } | null | undefined)?.stopReason;
        const userCancelled = ctrl.signal.aborted || turnCtx.isAborted();
        if (stopReason !== 'aborted' || userCancelled || attempt >= 2) break;
        // 첫 시도의 잔류 스트림·보충은 폐기한다 — 복구 시도의 완료 경계가 폐기물로 오염되지 않게.
        streamedTextSum = '';
        finalSupplement = null;
        try {
          debug.log('acp.turn', 'autoheal-retry', { sessionId: turnCtx.sessionId, attempt: attempt + 1 });
        } catch { /* observation cannot interrupt a turn */ }
      }
      // POST-TURN-LESSON-REVIEW r8 — 턴 종료: 누적 관측(도구 오류·write-gate 거부)을 friction 원장·
      // 신호 발화로 연결한다(Terra mustFix ① — 시험 외 실제 호출처). fail-soft: 스캔 실패가 턴 결과를
      // 무너뜨리지 않는다. 승인 거절·멈춤도 이 지점에서 관측에 추가된다(stopReason 기반).
      try {
        // CHAT-STOP-ENDS-THE-TURN — a person's own Stop is not a stall. Counting it asked a model for a lesson before the turn could
        // end, so the chat stayed busy 3 to 6 s after Stop and the next message waited.
        const personStopped = ctrl.signal.aborted || turnCtx.isAborted();
        if (stopReason === 'auth_rejected' || (stopReason === 'aborted' && !personStopped)) {
          turnObservations.push({ kind: stopReason === 'auth_rejected' ? 'approval-refused' : 'stalled', ref: `turn:${turnCtx.sessionId.slice(0, 18)}` });
        }
        if (turnObservations.length > 0) {
          // r12 — 원장 루트는 deps.lessonStateDir(없으면 운영 기본 elanousStateRoot). 시험은 임시 디렉터리 주입.
          // async 경로 = 값싼 모델 1회 요약(cheapLessonSummarizer · Terra r11 [1]).
          const scan = scanTurnSignalsAsync(deps.lessonStateDir ? { stateDir: deps.lessonStateDir } : {}, turnObservations);
          if (personStopped) void scan.catch(() => undefined); else await scan;
        }
      } catch { /* lesson scan cannot interrupt a turn */ }
      // ⭐ 인증 거절은 코어 턴이 «던지지 않고» 돌려준다 — 여기서 안 읽으면 서버는 end_turn 을 내고
      //   TUI 엔 «✔ 완료»만 남는다(TUI 결함 #22). 던져서 실패 경로(prompt-failed · 오류 줄)로 보낸다.
      if (stopReason === 'auth_rejected') {
        const rawError = (dispatchResult as { errorMessage?: unknown }).errorMessage;
        const error = new CoreTurnAuthRejectedError(typeof rawError === 'string' ? rawError : undefined);
        try {
          debug.log('acp.turn', 'auth-rejected', {
            sessionId: turnCtx.sessionId,
            model: turnModel,
            goalLoop: armGoalLoop,
            error: error.rawMessage.slice(0, 300),
          }, { level: 'warn' });
        } catch { /* observation cannot interrupt a turn */ }
        throw error;
      }
    } finally {
      clearInterval(poll);
    }
  });
}

/** Default message seed: single-shot `user` block with no history
 *  and no system prompt. Useful for 3-client ports that haven't
 *  plumbed persistence yet; production boot swaps this for a builder
 *  that pulls from the session history store. */
export const defaultAcpMessagesSeed: CoreTurnBridgeDeps['getMessages'] = ({
  userText,
}) => [{ role: 'user', content: userText }];
