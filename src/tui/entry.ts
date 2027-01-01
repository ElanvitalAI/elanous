import { recordHandActivity, recordTurnStart } from '../fed-state/turn-writer.js';

/** Keep a person's different draft, but do not redraw text that the queue just submitted. */
export function draftToRestoreAfterQueuedSubmission(draft: string, submitted: string): string | null {
  const draftText = draft.trim();
  if (!draftText || draftText === submitted.trim()) return null;
  return draft;
}
import { detectLocale } from '../expression/locale.js';
import { createDefunctReaper } from './defunct-reaper.js';
import { createIdleSidetabTickGate, loadTuiIdleCpuPolicy } from '../kit/tui-idle-cpu/index.js';
import { updateToolActivity, toolActivityLines, interleavedTurnLines, runningToolLabel, isToolRunLine, isToolActivityLine, TOOL_RUNNING_GLYPH, type ToolActivityRow } from './chat/tool-activity.js';
import { isDelegationTool, sanitizeCapsuleTaskLabel, settledCapsuleHintLine, type TurnProgressStep } from './chat/turn-progress-capsule.js';
import { keepBottomStatus } from './core/bottom-status.js';
import { readTuiSubagentStatusFromBridge } from './core/subagent-status.js';
import { getActiveAgentWorkerBridge } from '../nexus/worker-registry/agent-worker.js';
import { emitTurnLife } from '../debug/turn-life.js';
import { CTRL_C_ARM_MS, resolveCtrlCInInput } from '../chat/ctrl-c-in-input.js';
import { footerBreathingRoom } from './core/footer-breathing-room.js';
import { accountsRowLine, progressRowLine, renderStatusRows, STATUS_THREE_ROWS_MIN_HEIGHT, STATUS_TWO_ROWS_MIN_HEIGHT } from './chat/status-rows.js';
import { nextAssistantPreviewText } from './chat/assistant-preview.js';
import { C, initTui, initTuiPrimary, closeTui, injectKey, pendingKeyCount as tuiPendingKeyCount, lastHumanKeyAt as tuiLastHumanKeyAt, readKey, setTuiAltScreen, setTuiMouseCapture, type Key } from '../tui.js';
import { hasDisplayableCompletedToolBlock, nextTuiActivityRow, createNextTuiCompactPainter, createNextTuiHistoryCache, fitLogLine, foldTargetAtScreenRow, isNextTuiContextCountStatus, isToolFoldToggleKey, NEXT_TUI_TITLE, nextTuiCompactHeight, nextTuiStatusAfterWelcome, nextVisibleFoldTarget, renderNextTuiCompactFrame, safeStatusText, streamReplyLines, toolFoldBlockStarts, wheelScroll, wrapLogLines } from './core/render.js';
import { renderNextTuiEntryFrame, shellApprovalCommandViewport } from './core/entry-render.js';
import type { MessageBlock } from '../conv-substrate/message-block.js';
import { nextMessageBlockDetailLevel } from './chat/message-block-view.js';
import { addTranscriptMarker, missionArrivalText } from './chat/mission-arrival.js';
import { compactMarkerText, displayRowsAfterReload, mergeDisplayAfterCompact, newStoreSummaryId, previousAttemptMarker } from './core/compact-display.js';
import { restoreDisplayFromSnapshot, writeDisplaySnapshot } from './core/display-snapshot.js';
import { loadTuiTypingLatencyPolicy, reloadWaitMs } from './typing-latency-policy.js';
import { createMessageBlockSessionStore, upsertMessageBlock } from './core/message-block-session.js';
import { formatMessageBlockRawTrace, resolveMessageBlockRawTrace } from './core/message-block-raw-ref.js';
import { BackgroundJobStatus } from './chat/background-job-status.js';
import { MOUSE_RESIDUE_WINDOW_MS, MouseResidueGuard, composerViewport, replaceSlashPickerQuery, wheelDirection } from './input/composer.js';
import { inlineEditorInsert, type InlineEditorState } from '../input-core/inline-editor.js';
import { createContextRegistry } from '../context.js';
import { hasClipboardImage, readClipboardText } from '../clipboard/index.js';
import { registerClipboardImageAttachment } from '../clipboard/image-attachment.js';
import { pasteImagePath } from '../clipboard/image-path-paste.js';
import { imagePathMentions } from './input/image-mentions.js';
import { readClipboardPaste } from '../clipboard/paste.js';
import { carrySessionProvider, requestNewTuiSession } from './slash/new-session.js';
import { COMPACT_BUSY_STATUS, COMPACT_NO_SESSION_STATUS } from './slash/compact-command.js';
import { RESUME_BUSY_STATUS, parseResumeCommand } from './slash/resume-command.js';
import { reportTuiProgress, reportTuiTurn } from '../pty-shell/tui-run-state.js';
import { requestTuiSelfRestart as requestTuiSelfRestartNow, setTuiForegroundSessionId } from '../capture/tui-self-report.js';
import { createNextTuiQueue, type NextTuiSettledTurn, type NextTuiQueueInterruptReason } from './core/queue.js';
import { stripQueueModelContext, withInterruptedOnPurposeContext, withQueueNoticeContext, withReplacementCandidateContext } from '../chat/interjection.js';
import { preparePassiveResultCarry } from './passive-result-turn.js';
import { seatMailBundleText } from './seat-mail-digest.js';
import { triageBundleText, triageHumanText } from './triage/bulk-triage-hook.js';
import { replacementCandidateContextLine, replacementCandidateScreenLine } from '../chat/queue-supersede.js';
import { isTurnTypeaheadSteerable } from '../chat/turn-typeahead.js';
import { bootGuardHolds, isInterruptSubmitKey, oldestWaitSeconds, personQueueFile, personYieldDue, readHumanInputFirstPolicy, personQueueLeftReason, takePersonQueue, writePersonQueue } from './human-input-first.js';
import { agentDisplayLine, agentDisplayLines, applyAgentEvent, reconcileAgentOutputStatuses, reconcileNestedAgentSnapshot, type AgentDisplay } from './core/agents.js';
import { englishFooterText, nextTuiElapsedMs, nextTuiTurnIsPhase } from './chat/status-line.js';
import { decideNextTuiAutoContinue, startNextTuiTurn } from './core/turn.js';
import { decideTurnAutoRetry, TURN_AUTO_RETRY_MAX_ATTEMPTS } from './core/turn-auto-retry.js';
import { heldPreToolText } from './core/held-answer.js';
import { createTurnStallWatch, stallMinutes } from './core/turn-stall.js';
import { debug } from '../debug/log.js';
import { join as joinPath } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { createLoopWatchdog, LOOP_STALL_CATEGORY, planStallRestartArgv, startLoopWatchdogWorker, type LoopWatchdogWorkerHandle } from './loop-watchdog.js';
import { anchorStickyScroll, stickyScrollHint, stickyScrollResetAllowed, type StickyScrollMemo, type StickyScrollResetCause } from './core/sticky-scroll.js';
import { setCliStderrSink } from '../git-fs/cli-stderr.js';
import { createInputLagProbe, noteInputLagPaint, setInputLagProbe } from './input-lag-probe.js';
import type { NextTuiWakeup } from '../tui-client/next-wakeup.js';
import type { AssignmentGate } from '../resource-opt/assignment-gate.js';
import { PinnedAgents } from './chat/pinned-agents.js';
import { CapsuleActivity } from './chat/capsule-activity.js';
import { withCapsuleDone } from './chat/capsule-transcript.js';
import { createNoticeGate, nextNoticeRows } from './chat/notice-gate.js';
import { detectSeat, detectSeatTui } from '../seat/seat-boot-preamble.js';
import { createSeatQuietMail, loadSeatQuietPolicy, seatGoalContinueEnabled } from '../seat/seat-quiet-policy.js';
import { isHandSeat, pullGateOpen, type PullGateVerdict } from './work-pull-knock.js';
import type { SeatWorkPullMountDeps } from './seat-work-pull.js';
import { randomUUID } from 'node:crypto';
import type { CeoAcceptedTurn } from '../agent-events/ceo-ingress.js';
import { postCeoTurnReply, type CeoTurnRef } from './ceo-turn-reply.js';
import { createSeatApprovalHandler, seatApprovalLedgerPorts } from './seat-approval-policy.js';
import { paneApprovalCardHandler } from './approval-card-seam.js';
import { createSeatStopDriver, setSeatStopHandler } from './seat-stop-port.js';
import { createSeatModelDriver, setSeatModelHandler } from './seat-model-port.js';
import { defaultMsgStorePath, openMsgStore, readUnreadSummary } from '../msg/msg-store.js';
import { HQ_MAIL_REST, type HqMailRestRequest, type MailSweepResult, type QueueFacts, type ResetCounts } from '../kit/remote-hand/hq-mail-rest-contract.js';
import { HAND_RAISE_TICK_MS, createHandRaiseReplyGate, handRaiseClosedOn, isHandRaiseMail } from './hand-raise-reply-gate.js';
import { pullSeatAfterGoal, releaseBusyAfterSettle, settleSeatPullTurnEnd, type SeatPullAfterGoalDeps } from './seat-pull-after-goal.js';
import { WAKEUP_DEFER_MAX_MS } from '../skills/tools/schedule-wakeup.js';
import { createSelfWakeCoachFeed, DIVERTED_FEED_TICK_MS, turnOpenedByMail, type SelfWakeCoachFeed } from './self-wake-coach-feed.js';
import { countInterimDisplay, internalTurnOriginOfText, planInterimDisplay } from './chat/goal-interim.js';
import type { NextTuiLoopBranch } from '../tui-client/next-loop-command.js';
import { handleSignalsSlash, type SignalsSlashContext } from './slash/signals.js';
import { updatePtyManifestSession } from '../pty-shell/pty-manifest.js';
import { agentTurnBanner, continueBanner } from './chat/continue-banner.js';
import { createNextTuiCoreInput } from './core/input.js';
import { formatInlinePanel } from './input/inline-panel.js';
import { QUEUE_PANEL_HINT, paintQueueWaitRow, queueFullTextView, queuePanelKey, queuePanelMove, queuePanelOrder, queuePanelSpec, queueWaitRows, type QueuePanelAction, type QueuePanelViewing } from './input/queue-panel.js';
import { NextTuiQueueConflictError } from './core/queue.js';
import { createChildNoticeProducers } from './core/notice-producers.js'; // #38031 CHILD-NOTICE
import { createNeedsHumanPush } from './needs-human-push.js';
import { createNeedsHumanDeps } from './needs-human-wiring.js';
import { createSeatMailArrivalWatcher } from './seat-mail-arrival.js'; // #38031 자리 우편 도착 감시
import { createIdleEventWake, graphNodeEndNotice, graphRunIdleNotice, idleChildLabel } from './idle-event-wake.js';
import { createIdleWakeDoor } from './idle-wake-door.js';
import { createQueueFinishFirst, heldChip, midTurnMailAction, openContinuationTurn, personTurnMailGate, orderReleased, P1_PAUSE_NOTE, personQueuedCount, RESUME_PAUSED_WORK_PROMPT } from './queue-finish-first.js';
import { modelWakeDelayMs } from '../session-autopilot/goal-drive.js';
import type { StartTurnIfIdleOptions, StartTurnIfIdleResult } from '../chat/internal-turn-contract.js';
import { QUEUE_IDLE_STALL_MS, QUEUE_IDLE_TICK_MS, createQueueIdleWatchdog } from './core/queue-idle-watchdog.js';
import { seatMailOnArrived } from './seat-mail-on-arrived.js';
import { createFloodMeter } from './seat-mail-flood.js';
import { ledgerDelegationFacts } from '../msg/delegation-facts.js';
import { dropLapsedHeld } from './held-expiry.js';
import { createMailTriageWire } from './triage/mail-triage-wire.js';
import { senderAboveOnLadder } from './seat-mail-turn-policy.js';
import { offerSeatMailSteer } from './seat-mail-midturn-steer.js';
import { isNextTuiSlashCommandDraft } from './slash/during-turn.js'; // TUI-SLASH-DURING-TURN
import { enqueueMidTurnEvent } from '../session/mid-turn-events.js';
// OP-EVENT-WATCH-WAKE: event-watch-runner 는 동적 import (entry 는 훅만).
import { createLedgerReceiptWriter, readAckedSeatMailIds, readSeatMailMessages } from './seat-message-receipts.js'; // SEAT-INBOX B1-C 메시지 단위 notice ⊕ 영수증
import { queuedNoticesMatching } from './core/queued-notice-match.js';
import { readQueueResetSignal, writeQueueResetDone } from '../msg/seat-queue-reset.js';
import { readStewardMailPolicy } from '../kit/mail-route/steward-mail.js';
import { nextSlashCandidates } from './input/slash-complete.js';
import { createPromptHistoryStore, mergePromptHistory, moveEditorLine, upDownTarget } from './input/prompt-history.js';
import { nextFirstScreenLines } from './branches/first-screen.js';
import type { NextTuiHarnessRunner } from './branches/harness.js';
import type { GraphInstanceView } from '../../plugins/graph-instance-view/handlers/view-model.js';
import { LONG_SHELL_ESC_CONFIRMATION_MS, monotonicNowMs, requiresLongShellEscConfirmation } from '../esc-shell-timing.js';
import { graphProgressStatus } from '../graph-runner/graph-progress-observation.js';
import { projectGraphLoopViews, type GraphLoopView, type GraphViewEvent } from '../graph-view/model.js';
import { createGraphDetailController } from './graph-detail/controller.js';
import { createRunnerProgressProjector } from '../graph-view/runner-progress.js';
import { createNodeLivenessTui, nodeLivenessFooterLine, nodeLivenessProgressRow, withNodeLivenessToolRow } from '../graph-view/node-liveness-tui.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { createTurnHoldObserver, writeTurnHold } from '../kit/hand-stall/turn-hold.js';
import { graphViewShowsBlock, graphViewShowsHint, graphViewSurfaceMode, graphViewTurnLines } from '../graph-view/surface.js';
import { createShellApprovalSession, shellApprovalPromptHelp, shellApprovalPromptTitle } from './shell-approval-session.js';
import { createPublishApprovalHost } from './publish-approval-session.js';
import { openPublishApprovalUrl } from './publish-approval-open.js';
import { createHarnessAskUserSession, harnessAskUserComposerLines } from './harness-ask-user-session.js';
import { SYNCHRONIZED_OUTPUT_BEGIN, SYNCHRONIZED_OUTPUT_END, openSynchronizedOutputRegion, synchronizedOutputDisabledByEnv } from '../display/synchronized-output-region.js';
import { remoteFrameRows, ScreenPaintCache } from './core/screen-paint-cache.js';
import { newPtyPickerKey } from './sidetab/new-pty-picker.js';
import { formatSidetabSectionFrame, normalizeSidetabSectionOrder, reorderSidetabSections, sidetabSectionTargetAt, type SidetabSectionFrame, type SidetabSectionId } from './sidetab/sections.js';
import type { SerializedMessage } from '../session/index.js';
import { foldLedgerReply } from './reply-delta-fold.js';
import { formatTurnEndTime } from '../thinking-line.js';
import { displayNextPublicReplyText, projectUserReplyStatus, streamReplyProgress, turnReplyFailureMessage } from './core/next-public-reply.js';
import { nextTuiPublicHistory, publicUserText, shownAnswerCount } from './core/public-history.js';
import { foldExpandedIndexes, queueNoticeMeta, seatMailNoticeParts, toggleNoticePartFold, withNoticeOpenParts } from './chat/notice-fold.js';
import { chatRowsOnScreen, createTranscriptVanishDetector, vanishPreview } from './core/transcript-vanish.js';
import { logViewLines, personUtteranceRows } from './chat/log-view.js';
import { joinedSteerRows, liveSteerStatus } from './core/steer-status.js';
import { hideLiveJoinedSteers, liveJoinedSteerIndexes, settledToolParts, steerJoinedFlowLines, type SteerJoinMark } from './core/steer-join-flow.js';
// The common dispatch verdict lives in its own leaf so the entry chain can
// use it even when the wire leaf import failed (#38443 r4).
import { dispatchQueuedExternalEventOne, type QueuedExternalEventOne } from './queued-external-event-dispatch.js';
import { createEntryTurnDoor, humanFirstDetail, internalWakeBuffer, nextDoorOpener, runDoorTurn, doorOutcomeOf, type DoorTurnKind, type EntryTurnDoor } from './turn-events/door-wire.js';
import { createDraftKeyClock, isIdleDraft } from './input/draft-idle.js';
import { createSeatMailAdapter, createSeatMailBusBridge, type SeatMailAdapter, type SeatMailBusBridge } from './turn-events/mail-adapter.js';
import { createTurnEventBus } from './turn-events/bus.js';
import { createNoticeDedupeGate, completionKey } from './turn-events/notice-dedupe.js';
import { getAgentEventEmitter } from '../agent-events/emit.js';
import { takeTurnReport } from './turn-report.js';
import { liveHandTitleReporter, createModelReporter } from '../seat/hand-tab-title.js';
import { createAgentEventBridge, createTerminalAgentStatus } from './agent-event-bridge.js';
import { readCapsuleWakePolicy } from './orphan-completion-watch.js';
import { createDeadWaitTracker, nextTuiHeaderRows } from './dead-wait.js';
import { setBackgroundPendingProbe } from '../turn-capsule/background-pending.js';
import { wireNoticeEvents } from './agent-event-notice-wire.js';
import { createWakeupBusConsumer, openLateWakeupTurn, type WakeupBusConsumer } from './turn-events/wakeup-consumer.js';
import { nextTuiAuthFailureKindOf as authFailureKindOf } from '../tui-client/next-auth-preflight.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

let nextTuiRouteRegistry: typeof import('./core/registry.js') | undefined;
/** Full picker chrome: title + four candidates + hint (the previous fixed default). */
const INLINE_PANEL_MAX_ROWS = 6;
/**
 * ELN-QUEUE-PANEL-CTRLC-RACE (2026-11-18): the auto-submit Enter the queue drain replays after a turn ends
 * (dispatchQueued §8.6). It is the door's own handoff, not the person's key — the queue panel must not read
 * it as «edit the selected item»; it falls through to the ordinary submit path, its only purpose.
 */
const syntheticEnterKey: Key = { name: 'enter', ctrl: false, shift: false, raw: '\r' };

async function loadNextTuiRouteRegistry(): Promise<typeof import('./core/registry.js')> {
  nextTuiRouteRegistry ??= await import('./core/registry.js');
  return nextTuiRouteRegistry;
}

export { nextTuiQueueSuffix } from './core/queue.js';

export interface NextTuiActiveShellCall { readonly name: 'Bash' | 'RunShell'; readonly startedAtMonotonicMs: number }

export function nextTuiShellEscDecision(
  activeCalls: ReadonlyMap<string, NextTuiActiveShellCall>,
  nowMs: number,
): 'abort' | 'confirm' | null {
  if (activeCalls.size === 0) return null;
  return [...activeCalls.values()].some(({ name, startedAtMonotonicMs }) => {
    const elapsedMs = nowMs - startedAtMonotonicMs;
    // Keep the exact threshold stable when two fractional monotonic readings round apart by one ULP.
    const precisionMs = Number.EPSILON * Math.max(1, Math.abs(nowMs), Math.abs(startedAtMonotonicMs), LONG_SHELL_ESC_CONFIRMATION_MS);
    const thresholdElapsedMs = elapsedMs >= LONG_SHELL_ESC_CONFIRMATION_MS - precisionMs
      ? LONG_SHELL_ESC_CONFIRMATION_MS
      : elapsedMs;
    return requiresLongShellEscConfirmation(name, thresholdElapsedMs);
  }) ? 'confirm' : 'abort';
}

export { shellApprovalCommandViewport };

export { dispatchQueuedExternalEventOne, type QueuedExternalEventOne } from './queued-external-event-dispatch.js';

/**
 * JUD hold #123230 (request 123207 · OP #123241 P0) — the notice's `startChatTurn` wrapper:
 * the intake acknowledgement binds to the REAL turn start. `runDoorTurn` returns false when
 * the door REFUSED the turn reservation (busy, or the holder is gone) — the body never ran and
 * nothing threw, so silence must not read as acceptance: refused → `failed` (the entry answers
 * a refusal — never a 👀 for a no-op); started → `accepted` (the honest 👀 moment); a throwing
 * start → `failed` + rethrow (afterDispatch still frees the unstarted hold).
 */
export function startChatTurnWithIntakeAck(input: {
  readonly startChatTurn: (text: string, status: string) => boolean;
  readonly notifyTurnIntake: (id: string, status: 'accepted' | 'failed' | 'cancelled', turn?: CeoAcceptedTurn) => void;
  readonly acceptedTurn?: () => CeoAcceptedTurn | undefined;
  readonly noticeId: string;
  readonly render: () => void;
}): (text: string, status: string) => void {
  const { startChatTurn, notifyTurnIntake, noticeId, render } = input;
  return (text, status) => {
    let started: boolean;
    try {
      started = startChatTurn(text, status);
    } catch (error) {
      notifyTurnIntake(noticeId, 'failed');
      throw error;
    }
    notifyTurnIntake(noticeId, started ? 'accepted' : 'failed', started ? input.acceptedTurn?.() : undefined);
    render();
  };
}

/** A dequeued internal turn is spent only if the real door starts its body. */
export function startInternalTurnWithWakeAck(
  request: { turnId: string },
  start: () => boolean,
  confirm: (turnId: string, started: boolean) => void,
): boolean {
  let started = false;
  try {
    started = start();
    return started;
  } finally {
    confirm(request.turnId, started);
  }
}

type NextTuiTermSession = {
  id: string;
  title: string;
  kind: string;
  status: 'running' | 'backgrounded' | 'completed' | 'killed' | 'exited';
  cwd?: string;
  exitCode?: number | null;
};

/** What the C6 seam sees at the wake (also emitted as turn-life:queue-wake-seen). */
export interface QueueWakeBarrierState {
  readonly busy: boolean;
  readonly queued: number;
  readonly pendingKeys: number;
  readonly draftChars: number;
  readonly door: 'off' | 'idle' | 'reserved' | 'running' | 'closing';
}

export interface NextTuiOptions {
  /** Root launch flags select this process's session without editing shared config. */
  readonly initialProvider?: { readonly provider: string; readonly model?: string };
  /** Existing authenticated Nexus member session, supplied by the Next host. */
  readonly memberBoardSession?: import('../tui-client/next-member-board-session.js').MemberBoardSessionSource;
  readonly resumeSessionId?: string;
  readonly sidetabMode?: 'off' | 'collapsed' | 'open';
  readonly compactHeight?: number;
  /** Test seam for the approval panel deadline; production uses the REPL timeout. */
  readonly shellApprovalTimeoutMs?: number;
  /** Test seam: silence (ms) with nothing running after which a turn is judged stalled (default 15 min). */
  readonly turnStallLimitMs?: number;
  /** Test seam: idle-with-queue time (ms) after which the queue watchdog wakes the loop (default QUEUE_IDLE_STALL_MS). */
  readonly queueIdleStallMs?: number;
  /** SEAT-WORK-PULL (OP #139787) — mount override for tests; null disables the pull outright. */
  readonly workPullForTest?: {
    readonly seat?: string | null;
    readonly intervalMs?: number;
    readonly pullDeps?: NonNullable<SeatWorkPullMountDeps['pullDeps']>;
  } | null;
  /** Test seam: the seat whose saved plan boots into the queue (production: process.cwd() and the real home). */
  readonly seatPlanBootForTest?: { readonly cwd: string; readonly home: string };
  /**
   * C6 sim seam (CX-9 #89715): awaited when a queueWake reaches the key loop, before the door/dispatch decides.
   * A PTY test holds the wake here until its person input is typed, then releases it — the boot-notice vs first-Enter
   * race becomes deterministic. Production never sets it.
   */
  readonly queueWakeBarrierForTest?: (state: QueueWakeBarrierState) => Promise<void>;
  /** Read-only terminal session source; injectable so the Next slash stays testable without PTYs. */
  readonly termSessions?: {
    list(): readonly NextTuiTermSession[] | Promise<readonly NextTuiTermSession[]>;
  };
  /** Test seam for the registry-loaded harness branch; production reuses the local CLI adapter. */
  readonly harnessRunner?: NextTuiHarnessRunner;
  /** Test seam for rendering the real attachment footer without invoking a file picker. */
  readonly contextAttachmentsForTest?: readonly (readonly [token: string, path: string])[];
}

const sidetabOpenBySession = new Map<string, boolean>();

/** TUI-IDLE-CPU-SPIN: the public view of the transcript, memoised so an idle render (sidetab 1 s timer) hands the
 *  history cache the SAME array and skips re-wrapping every message. Invalidated exactly like the former inline cache. */
// TUI-LONG-PASTE-SPIN — one display copy per saved row object (the transcript row memo is keyed by row object).
const tabbedReplyRows = new WeakMap<SerializedMessage, SerializedMessage>();
function tabbedReplyRow(message: SerializedMessage): SerializedMessage {
  let row = tabbedReplyRows.get(message);
  if (!row) tabbedReplyRows.set(message, row = { ...message, content: displayNextPublicReplyText(message.content) });
  return row;
}

/** Same rows, same objects, same order. */
export function sameRows(a: readonly SerializedMessage[], b: readonly SerializedMessage[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

/** The composer's paste chip token (core/input.ts · «[Paste #N · +L lines · full text]»). */
const PASTE_CHIP = /\[Paste #\d+ · /u;

/** Rows a degraded loop still draws (the newest ones). */
export const DEGRADED_TAIL_ROWS = 200;
const DEGRADED_HIDDEN_ROW: SerializedMessage = Object.freeze({ role: 'system', content: '' }) as SerializedMessage;
let degradedTailCache: { from: readonly SerializedMessage[]; view: SerializedMessage[] } | null = null;
/** The same array with every row before the newest DEGRADED_TAIL_ROWS replaced by one shared empty system row —
 *  saved indexes (anchors · fold state) stay valid, the renderer skips the hidden rows. */
export function degradedTail(messages: readonly SerializedMessage[]): readonly SerializedMessage[] {
  if (messages.length <= DEGRADED_TAIL_ROWS) return messages;
  if (degradedTailCache?.from === messages) return degradedTailCache.view;
  const cut = messages.length - DEGRADED_TAIL_ROWS;
  const view = messages.map((message, index) => index < cut ? DEGRADED_HIDDEN_ROW : message);
  degradedTailCache = { from: messages, view };
  return view;
}

/** TUI-LONG-PASTE-SPIN — has the transcript caught up with the person's echoed line? The saved row may carry model-only
 *  context around the same words (queue/steer notes · the bulk-triage card at its head), so both sides are compared
 *  without it. Before this, a triage card made the echo never retire: a new message array every frame. */
export function pendingEchoSettled(messages: readonly SerializedMessage[], from: number, echo: string): boolean {
  const want = stripQueueModelContext(echo).trim();
  for (let index = Math.max(0, from); index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role !== 'user') continue;
    if (message.content === echo || stripQueueModelContext(message.content).trim() === want) return true;
  }
  return false;
}

export function createNextTuiPublicHistoryView(): (visible: readonly SerializedMessage[], busy: boolean, turnStartedAt?: number, steersInFlow?: boolean) => readonly SerializedMessage[] {
  let cache: { source: readonly SerializedMessage[]; length: number; busy: boolean; since: number | undefined; steersInFlow: boolean;
    last: SerializedMessage | undefined; view: readonly SerializedMessage[] } | null = null;
  return (visible, busy, turnStartedAt, steersInFlow = false) => {
    const since = busy ? turnStartedAt : undefined;
    if (!cache || cache.source !== visible || cache.length !== visible.length || cache.last !== visible.at(-1) || cache.busy !== busy || cache.since !== since
      || cache.steersInFlow !== steersInFlow) {
      // TUI-STEER-ECHO-BELOW-LATEST-TOOL — the running turn's joined person rows are drawn in the live flow at their join
      // point (steer-join-flow.ts), so the transcript keeps their index but not the row while the turn runs.
      const source = steersInFlow && since !== undefined ? hideLiveJoinedSteers(visible, since) : visible;
      cache = { source: visible, length: visible.length, busy, since, steersInFlow, last: visible.at(-1),
        // A running turn hides only ITS OWN saved answer (the live preview shows it); an earlier answer stays.
        view: nextTuiPublicHistory(source, busy && since !== undefined ? { since } : busy).map((message) => message.role === 'assistant' && message.content.includes('\t')
          ? tabbedReplyRow(message) : message) };
    }
    return cache.view;
  };
}

interface SlashPickerCandidate { readonly value: string; readonly description: string }

/** Local chat entry: history and input are TUI-owned; turn execution stays shared. */
export async function showNextTui(options: NextTuiOptions = {}): Promise<void> {
  if (!process.stdin.isTTY) throw new Error('elanous --tui next requires stdin TTY');
  // SEAT-TUI-SINGLETON-PASSIVE — decided before anything reads the seat: a second TUI on a driven seat marks itself
  // passive (seat-identity door → «not a seat»: no seat mail · loops · steward) and never starts autopilot.
  const seatDrive = (await import('./seat-drive-wire.js')).bootSeatDrive((event, data) => { debug.log('seat.drive', event, data); });
  const { refuseDuplicateHand, passiveTimer } = await import('./seat-drive-wire.js');
  const refusal = await refuseDuplicateHand(seatDrive);
  if (refusal) { process.stderr.write(refusal + '\n'); process.exitCode = 1; return; }
  try { (await import('../seat/seat-local-instructions.js')).ensureSeatLocalInstructions(process.cwd()); }
  catch (error) { debug.log('tui.local-instructions', 'next-start-skipped', { error: error instanceof Error ? error.message : String(error) }); }
  if ((process.stdout.columns || 0) < 20 || (process.stdout.rows || 0) < 6) {
    throw new Error('elanous --tui next requires at least 20 columns and 6 rows');
  }
  const { readNextTuiStatusModel, nextTuiFooterModel } = await import('./chat/status-model.js');
  // the model the last main turn answered with (local-chat-turn lastModels) — the footer's «effective model» fallback
  const lastAnsweredModel = (sessionId: string): string | null => { try { return (require('../tui-client/local-chat-turn.js') as typeof import('../tui-client/local-chat-turn.js')).localChatModel(sessionId); } catch { return null; } };
  const { statusModelWithFallback } = await import('../llm/fallback-active.js');
  const dashboardRuntime = await (await import('../tui-client/next-dashboard-runtime.js')).loadNextTuiDashboardRuntime();
  const { appendMessage, createSession, loadSession, loadSessionIncremental, resolveSessionId, rewriteSessionMessages, sessionRoot, setActiveSessionId, updateSessionMeta } = await import('../session/index.js');
  const simWorldId = process.env.ELANOUS_SIM_WORLD_ID?.trim();
  const simWorld = simWorldId ? (await import('../ux-sim/world.js')).loadWorld(simWorldId) : null;
  const simWorldWatch = simWorld ? await import('../ux-sim/world-watch.js') : null;
  // A bare launch is a fresh human conversation. Automation CLIs share the
  // active-session pointer. Only a verified hand owner can also resume its own parked session.
  const hand = seatDrive.decision?.mode === 'owner' && seatDrive.seat &&
    (await import('../seat/hand-model-enforce.js')).isHandSeat(seatDrive.seat) ? seatDrive.seat : null;
  const idle = hand ? await import('./hand-idle.js') : null;
  const park = hand && idle ? idle.parkedSeat(sessionRoot(), hand) : null;
  const requested = options.resumeSessionId ?? park?.resume(resolveSessionId);
  let handQuietSince = Date.now();
  let id = requested ? resolveSessionId(requested) : null;
  if (requested && !id) throw new Error(`session not found: ${requested}`);
  // ELN-DEFUNCT-REAP (#40491 FU): snapshot & reap pre-execve or unowned <defunct> children by exact PID
  // before the TUI spawns its own children, preserving RunShell/Bash/LocalChatSession exit-code ownership.
  const defunctReaper = createDefunctReaper({
    onReaped: (pids) => {
      try { debug.log('tui.defunct-reaper', 'reaped', { pids, count: pids.length }); } catch { /* observation cannot fail */ }
    },
  });
  defunctReaper.start();
  if (!id) {
    id = createSession({ source: 'tui', ...(simWorldId ? { title: `SIM-TUI ${simWorldId}` } : {}) }).id;
    setActiveSessionId(id);
  }
  setTuiForegroundSessionId(id);
  if (options.initialProvider) {
    const { parseSessionProvider, setSessionProvider } = await import('../tui-client/session-provider.js');
    setSessionProvider(id, parseSessionProvider(options.initialProvider.provider, options.initialProvider.model));
  }
  // SEAT-MODEL-DESIRED: a seat that was offline when its world-ledger model changed takes it at boot (a launch --model holds
  // until the ledger is written again — newest wins). Off the paint path; the first turn boundary converges again anyway.
  const bootSessionId = id;
  const bootSeatModel = (async (): Promise<{ readonly kind: string }> => {
    const converge = await import('../tui-client/seat-model-converge.js');
    if (options.initialProvider) { converge.holdLaunchModel(bootSessionId); return { kind: 'none' }; }
    return converge.convergeSeatModelForSession(bootSessionId);
  })().catch((): { readonly kind: string } => ({ kind: 'none' }));
  let session = id ? loadSession(id) : null;
  let messages = session?.messages ?? [];
  /** TUI-ANSWER-VANISH ⑤ — the reload that replaced `messages` since the last frame, and the running turn's door. */
  let vanishReload: 'compaction' | 'compact-reload' | 'session-reload' | undefined;
  let vanishTurnDoor: string | undefined;
  let vanishTurnSource: string | undefined;
  const vanishRowLines = new WeakMap<SerializedMessage, { columns: number; lines: readonly string[] }>();
  const observeVanish = createTranscriptVanishDetector((event) => {
    debug.log('tui.transcript', 'answer-vanished', { ...event }, { level: 'info' });
  });
  /** TUI-ANSWER-VANISH-ON-TOOLCALL — first-class record of what a transcript reload did to shown answers. */
  const observeTranscriptReload = (before: readonly SerializedMessage[], after: readonly SerializedMessage[], at: string, sessionId: string | undefined): void => {
    const was = shownAnswerCount(before);
    const now = shownAnswerCount(after);
    if (now < was) debug.log('tui.transcript', 'answer-drop', { at, sessionId, before: was, after: now }, { level: 'warn' });
    else if (now > was) debug.log('tui.transcript', 'answer-commit', { at, sessionId, before: was, after: now });
  };
  // The seat ledger is touched only on next-TUI boot, and only when the
  // optional seat directory exists. The one dashboard module below is the
  // turn-start segments recorder wired over the shared turn delegation.
  const { createSeatMailHeaderHook } = await import('./seat-mail-boot.js');
  // ELN-PLAN-WIRE-SEAT: rebuilt below once the prompt queue exists, so the header can show «계획 k/m».
  let seatMailHeader = createSeatMailHeaderHook(process.cwd());
  let seatPlan: import('./seat-mail-boot.js').SeatPlanRuntime | null = null;
  let seatPlanLink: ReturnType<typeof import('./seat-mail-boot.js').createSeatPlanTurnLink> | null = null;
  const input = createNextTuiCoreInput();
  let status = 'Enter 전송 · Esc 취소 · Ctrl+Q 종료';
  // U1a · #22868 — the empty-input Ctrl+C arm-exit contract (same resolver as the chat key loop).
  let ctrlCArmedAt: number | null = null;
  let ctrlCHintTimer: ReturnType<typeof setTimeout> | null = null;
  // #39550 r4 — 이 arm 이 footer status 슬롯에 쓴 안내 텍스트(«자기 안내»). 만료·clear-input이 슬롯을 되돌리는
  // 것은 «자기가 띄운 종료 안내»가 아직 그 슬롯에 있을 때뿐이다(#22868 «다른 키 사이엔 아무것도 안 함»).
  let ctrlCHintText: string | null = null;
  let graphProgressLine: string | null = null;
  // NEXT-TUI-INPUT-HISTORY: prompts survive sessions per working directory (slash commands included, secrets never).
  const promptHistory = createPromptHistoryStore(process.cwd());
  let savedPrompts = promptHistory.load();
  const rememberPrompt = (text: string): void => {
    const trimmed = text.trim();
    // A folded paste token cannot be expanded again later; such a prompt is not recalled.
    if (!trimmed || /\[Paste #\d+ · /u.test(trimmed)) return;
    promptHistory.record(trimmed);
    savedPrompts = [...savedPrompts.filter((item) => item !== trimmed), trimmed];
  };
  const historyPrompts = (): string[] => mergePromptHistory(savedPrompts,
    messages.filter((message) => message.role === 'user').map((message) => message.content));
  // GRAPH-VIEW-TRIGGER (개정 4): the turn's graph loops as an inline block in the conversation stream;
  // ELANOUS_NEXT_TUI_GRAPH_VIEW overrides config `ui.graphView` (`hint` | `auto` | `off`).
  let configuredGraphView: string | undefined;
  try { configuredGraphView = (await import('../user-config.js')).getUserConfig().ui?.graphView; } catch { /* default inline */ }
  const graphViewMode = graphViewSurfaceMode(process.env.ELANOUS_NEXT_TUI_GRAPH_VIEW ?? configuredGraphView);
  let graphView = createRunnerProgressProjector();
  // NODE-INNER-PROGRESS «추가» 4): the run ledger drives the tool row and progress row without a sidetab; a stalled
  // node queues its notice (childNotices exists by the time a turn observes a graph run).
  const nodeLivenessTui = createNodeLivenessTui({ root: effectiveInstanceRoot(),
    onStalled: (text) => { childNotices.graphNodeStalled(text); } });
  let executionModelBadge: string | undefined;
  let resolveExecutionModelBadge: (() => string | undefined) | undefined;
  let executionModelBadgeLoading = false;
  let tuiClosed = false;
  let welcomePending = true;
  let lastCompactCount: string | null = null;
  const compactHeight = nextTuiCompactHeight(process.env.ELANOUS_NEXT_TUI_COMPACT_HEIGHT, options.compactHeight);
  let compactMode = (process.stdout.rows || 24) <= compactHeight;
  // ⌨️ TUI-TYPING-LAG-OBS — compact 칠도 실제 화면 write 이므로 칠 훅을 건다(full-screen paintScreen
  // 의 훅과 같은 계약. 없으면 compact 모드에서 키가 쌓이고 1000ms ABANDON 로 버려져 줄이 0건이 된다).
  const compactPainter = createNextTuiCompactPainter((text) => { process.stdout.write(text); noteInputLagPaint(); });
  let busy = false;
  let handPregateAfterTurn: (() => void) | undefined;
  /** PASSIVE-HOLD-WHILE-BUSY — only a federation seat flushes passive mail at idle (a member TUI keeps the batch window). */
  const seatPassiveFlush = detectSeat(process.cwd()) !== null;
  const activeShellCapsules = new Set<string>();
  const agentEventSink = getAgentEventEmitter();
  const turnReport = takeTurnReport();
  const terminalAgentStatus = createTerminalAgentStatus(process.stdout);
  const agentEvents = createAgentEventBridge(agentEventSink, undefined, terminalAgentStatus);
  // HAND-NAME-NEUTRAL-DYNAMIC ①: a hand seat's els tab title follows its cell · space · model (turn start/end · off the turn path).
  const liveModel = async (): Promise<string | undefined> => {
    const [{ getUserConfig }, { configForSessionProviderTurn, getSessionProvider }] = await Promise.all([import('../user-config.js'), import('../tui-client/session-provider.js')]);
    return (await configForSessionProviderTurn(getUserConfig(), id ? getSessionProvider(id) : undefined)).llm.model;
  };
  const handTitle = agentEventSink ? liveHandTitleReporter({ cwd: process.cwd(), emit: (meta) => agentEventSink.meta(meta), model: liveModel }) : null;
  // ELS-MODEL-META-ALL-SEATS: every eln (not only hands) tells els its live model — boot, each turn edge, and after /model.
  const modelReport = agentEventSink ? createModelReporter({ model: liveModel, emit: (meta) => agentEventSink.meta(meta) }) : null;
  const refreshHandTitle = (reason: string): void => {
    setImmediate(() => {
      if (handTitle) void handTitle.refresh(reason);
      if (modelReport) void modelReport.refresh();
      // ACP-PARITY-WARM-POOL — an `agy:`/`claude:` brain starts its ACP worker now (background) instead of on the first turn.
      if (reason === 'boot' || reason === 'model') {
        void Promise.all([liveModel(), import('../llm/acp-llm/route.js')])
          .then(([model, route]) => { route.prewarmAcpBrain(model); })
          .catch(() => { /* warm-up is best effort; the first turn starts the worker */ });
      }
    });
  };
  refreshHandTitle('boot');
  void bootSeatModel.then((outcome) => { if (outcome.kind === 'applied') refreshHandTitle('model'); });
  // ELN-BLOCKED-BANNER-STALE: clears matching «⏸ Blocked … a person is needed» rows from the TUI notice tray (bound once notices/render exist).
  let clearBlockedNotices = (_causeKey?: string, _bannerLine?: string): boolean => false;
  // NEED-HUMAN-PUSH: the needs-person block is also pushed up the ladder (coordinator → OP → CEO card), one mail per block.
  const needsHuman = createNeedsHumanPush(createNeedsHumanDeps({ cwd: process.cwd(), resumeWith: () => { agentEvents.resume(); goalContinue?.noteHumanTurn(); clearBlockedNotices(); } }));
  let outerElsArmed = false; // ELS-NESTING-RULE ③: the session already lives in an els pane; this eln closes and els takes the terminal
  let handoffExit = false;
  /** #38510 r1 MF1: every busy flip is a turn boundary the idle watchdog must see (set once it exists). */
  let onBusyFlip: (() => void) | null = null;
  // CAPSULE-C2 (flag on): the one turn door; a chat turn's end (busy → false) gives its reservation back.
  let entryDoor: EntryTurnDoor | null = null;
  // A ref, not a let: it is assigned inside the boot closure below, which a `let` narrowing would hide (TS2339 never).
  const seatStopRef: { current: ReturnType<typeof createSeatStopDriver> | null } = { current: null };
  const seatModelRef: { current: ReturnType<typeof createSeatModelDriver> | null } = { current: null };
  let doorTurnKind: DoorTurnKind | undefined;
  // O2 (TC #94744): the bus's first consumer — a late one-shot the scheduler gave up on opens its turn through the door.
  let wakeupBusConsumer: WakeupBusConsumer | null = null;
  let wakeupBusTurn: string | null = null;
  // QUEUE-FINISH-FIRST (CEO 11-24 12:4x) — the seat's own work finishes before ordinary mail opens a turn.
  // OP-WAKE-COMMIT-BATCH — the digest window starts at the previous batch turn (done rows since then).
  let opDigestSince = Date.now();
  const opPulseDigest = (wakes: number): string | null => {
    try {
      const { readPulseDigest } = require('../op-control/pulse-digest.js') as typeof import('../op-control/pulse-digest.js');
      const text = readPulseDigest('OP', opDigestSince, wakes);
      opDigestSince = Date.now();
      // FED-OBSERVE — the federation's anomalies (latest `eln fed snapshot`, ≤1.5k chars) ride the same digest.
      const { readFedAnomalyDigest } = require('../op-control/pulse-digest.js') as typeof import('../op-control/pulse-digest.js');
      const fed = readFedAnomalyDigest();
      return [text, fed].filter((part): part is string => !!part).join('\n\n') || null;
    } catch { return null; }
  };
  const finishFirst = createQueueFinishFirst({ log: (category, event, data) => { debug.log(category, event, data); }, holdOnlyWhileBusy: seatPassiveFlush,
    // OP-INBOX-PULSE-BATCH (CEO 11-26) — the OP seat (same resolution as the seat-mail bell) batches non-P0 mail to the pulse.
    opBatch: isOpFaceSeat(detectSeat(process.cwd())?.seat),
    // SEAT-QUEUE-PRIORITY-LANES — P1 joins at the next turn boundary (steward-mail.yaml lanes.p1JoinWithinSeconds).
    ...(() => { try { return { opBatchActionMaxMs: readStewardMailPolicy().lanes.p1JoinWithinMs }; } catch { return {}; } })() });
  // RESOURCE-OPT-STEWARD — a non-HQ seat's turn end is a seat-idle event for the HQ steward (throttled file write).
  let seatIdleSignal: (() => boolean) | null = null;
  // HUMAN-INPUT-FIRST ② — set once the person-queue mirror exists (below); called when a turn starts.
  let personLineInFlightClear: (() => void) | null = null;
  // PULL-KNOCK-HAND-GATE: any turn (mail · notice · internal) that ended since boot opens the pull/boot-wake gate.
  let turnCompletedSinceBoot = false;
  // backgroundJobs is built later in boot — read lazily; before it exists (or unreadable) = 0.
  const backgroundRunning = (): number => { try { return backgroundJobs.snapshot()?.running ?? 0; } catch { return 0; } };
  let lastBackgroundRunning = 0;
  // CAPSULE-DONE-WAKES-HAND (12-03 P0) — the capsules this session waits on: the H9 self-restart waits for them, and a seat
  // whose chat child died with them still running shows the dead-wait marker (graphs/policies/capsule-wake.yaml).
  const capsuleWakePolicy = readCapsuleWakePolicy();
  const deadWait = createDeadWaitTracker(capsuleWakePolicy);
  let deadWaitShown: string | null = null;
  const offBackgroundProbe = setBackgroundPendingProbe(() => deadWait.running() > 0 || activeShellCapsules.size > 0 || backgroundRunning() > 0);
  const setBusy = (next: boolean): void => {
    if (busy === next) return;
    busy = next;
    handQuietSince = Date.now();
    passiveIdle?.turn(next);
    if (!next) turnCompletedSinceBoot = true;
    // HUMAN-INPUT-FIRST ② — the handed-off person line is in the running turn now; the restart mirror lets it go.
    if (next && personLineInFlightClear) personLineInFlightClear();
    // IDLE-WITH-WORK-CLAIM-FOR — an idle fact carries the running background tasks (the KPI skips a hand whose capsule runs).
    try { recordHandActivity(next, undefined, next ? 0 : backgroundRunning()); } catch { /* fed-state fail-open */ }
    // PASSIVE-HOLD-WHILE-BUSY — a seat holds passive mail only while busy; idle = the held digest is due now.
    if (seatPassiveFlush) { try { queue.setSeatIdle(!next); } catch { /* queue not built yet (boot) */ } }
    if (!next && seatIdleSignal) { try { seatIdleSignal(); } catch { /* fail-open */ } }
    if (next) finishFirst.noteTurnStarted();
    if (next) { deadWait.turnStarted(); deadWaitShown = null; }
    agentEvents.busy(next);
    if (next) turnReport?.began(); else turnReport?.ended(messages);
    refreshHandTitle(next ? 'turn-start' : 'turn-end');
    if (!next) handPregateAfterTurn?.();
    if (!next && wakeupBusTurn !== null) { wakeupBusConsumer?.settle(wakeupBusTurn, doorOutcomeOf(doorTurnKind)); wakeupBusTurn = null; }
    if (!next) { entryDoor?.endTurn(doorTurnKind); doorTurnKind = undefined; }
    // SEAT-GRACEFUL-QUIT-CONTROL: a quit/migrate that waited for this turn runs now (checkpoint → exit/restart).
    if (!next && seatStopRef.current) void seatStopRef.current.turnEnded().catch((error) => { debug.log('seat-stop', 'turn-end-failed', { error: String(error).slice(0, 200) }, { level: 'warn' }); });
    // TUI-MODEL-SWITCH-EASY: a seat-ledger model that replaced the person's /model choice at this turn's start is said once.
    if (!next && id) {
      try {
        const note = (require('../tui-client/seat-model-converge.js') as typeof import('../tui-client/seat-model-converge.js')).takeSeatModelNotice(id);
        if (note) pushNotice(note);
      } catch { /* notice is best-effort; the footer still shows the model */ }
    }
    // SEAT-PROVIDER-EXTERNAL-CONTROL: a provider/model change queued while busy applies at this turn boundary (no restart).
    if (!next && seatModelRef.current) {
      void seatModelRef.current.turnEnded().then((outcome) => {
        if (outcome !== 'none' && outcome !== 'applied-next-turn') {
          debug.log('seat-model', 'turn-end-apply-failed', { outcome, sessionId: id ?? null }, { level: 'warn' });
          try { emitTurnLife('turn-life:seat-provider-apply-failed', { outcome, sessionId: id ?? null }); } catch { /* observability is fail-open */ }
        }
      }).catch((error) => { debug.log('seat-model', 'turn-end-failed', { error: String(error).slice(0, 200) }, { level: 'warn' }); });
    }
    onBusyFlip?.();
  };
  let turnElapsedMs: number | undefined;
  /** ELN-TURN-END-STALL: signs of life from the running turn; a long silence with nothing running ends it. */
  let turnStallWatch = createTurnStallWatch({ now: () => performance.now(), limitMs: options.turnStallLimitMs });
  let turnStallHandled = false;
  let turnStallStatus: string | null = null;
  let measuredUsage: { inputTokens?: number; outputTokens?: number } | undefined;
  let streamedOutputChars: number | undefined;
  let telemetrySessionId: string | null = null;
  let turnElapsedTimer: ReturnType<typeof setInterval> | null = null;
  let turnAbort: AbortController | null = null;
  let turnDone: Promise<void> | null = null;
  let humanQuitRequested = false;
  let scroll = 0;
  /** TUI-STICKY-SCROLLBACK: the last frame's row count, so a scrolled view keeps its top row as rows arrive. */
  let stickyMemo: StickyScrollMemo | null = null;
  /** Move the view back to the bottom only for the person's own action; a turn end never steals it. */
  const resetScroll = (cause: StickyScrollResetCause): void => {
    if (scroll <= 0) return;
    if (!stickyScrollResetAllowed(cause)) {
      debug.log('tui.scroll', 'reset-blocked', { cause, scroll, maxScroll, unseenRows: stickyMemo?.unseenRows ?? 0 }, { level: 'info' });
      return;
    }
    debug.log('tui.scroll', 'reset', { cause, scroll, maxScroll }, { level: 'info' });
    scroll = 0;
    if (stickyMemo) stickyMemo = { ...stickyMemo, unseenRows: 0 };
  };
  const applyWheel = (direction: 'up' | 'down'): void => {
    const before = scroll;
    scroll = wheelScroll(scroll, direction, maxScroll);
    debug.log('tui.scroll', 'wheel', { delta: direction === 'up' ? 'up' : 'down', from: before, scroll, maxScroll }, { level: 'debug' });
  };
  const prepareHistory = createNextTuiHistoryCache();
  const publicHistoryView = createNextTuiPublicHistoryView();
  /** Wall clock of the running turn's start — which saved answer is the running turn's own (public history ④). */
  let runningTurnStartedAt: number | undefined;
  let chatTurnActive = false;
  // The compact path's retained-prefix measure gets its own slot so it never evicts the full history.
  const prepareRetainedHistory = createNextTuiHistoryCache();
  let compactSourcesCache: { messages: readonly SerializedMessage[]; sources: string[] } | null = null;
  let maxScroll = 0;
  let focus: 'input' | 'log' = 'input';
  let sidetabEnabled = options.sidetabMode !== 'off';
  let sidetabViewMode: 'current' | 'all' | 'workspaces' = 'current';
  const expandedWorkspaceIds = new Set<string>();
  let sidetabOpen = sidetabEnabled && (session?.meta.uiState?.sidetabOpen ?? sidetabOpenBySession.get(id!) ?? options.sidetabMode === 'open');
  let sidetabSelected = 0;
  let sidetabSectionOrder = normalizeSidetabSectionOrder(session?.meta.uiState?.sidetabSectionOrder);
  let sidetabSectionFrame: SidetabSectionFrame | null = null;
  let sidetabSectionScroll: number | null = null;
  let sidetabDragSource: SidetabSectionId | null = null;
  let sidetabDragOver: SidetabSectionId | 'end' | null = null;
  let sidetabMode: 'list' | 'new' = 'list';
  let sidetabRich = false;
  let richView: GraphInstanceView | null = null;
  let richSelectedIndex = 0;
  let richRead: ((runId?: string) => GraphInstanceView | null) | null = null;
  let richRender: ((view: GraphInstanceView, width: number, height: number, selectedNodeId?: string) => string[]) | null = null;
  const refreshRichView = (): void => {
    if (!sidetabRich || !richRead) return;
    try {
      richView = richRead(sidetabRows[sidetabSelected]?.runId);
      richSelectedIndex = Math.min(richSelectedIndex, Math.max(0, (richView?.nodes.length ?? 1) - 1));
    }
    catch { richView = null; }
  };
  const richNodeCount = (): number => richView?.nodes.length ?? 0;
  let sidetabFocused = false;
  let sidetabContextMenu: { rowId: string; menu: import('../ui/context-menu-registry.js').Menu } | null = null;
  let sidetabRename: { rowId: string; previousEditor: InlineEditorState } | null = null;
  let sidetabCloseRowId: string | null = null;
  let sidetabChordPending = false;
  let sidetabChordTimer: ReturnType<typeof setTimeout> | null = null;
  let sidetabRemoteFrame: string | null = null;
  let sidetabRows: import('./sidetab/list.js').SidetabRow[] = [];
  let remoteSidetabRows: import('./sidetab/list.js').SidetabRow[] = [];
  let remoteSidetabRefreshPending = false;
  let elsSidetabRows: import('./sidetab/list.js').SidetabRow[] = [];
  // ELS-DESKTOP-SIDETAB-SUBSCRIBE: the server's push feed; null while the panel is closed. The 1 s timer polls only when it is not live.
  let elsFeed: import('./sidetab/els-subscribe.js').ElsFeed | null = null;
  let elsSidetabRefreshPending = false;
  let sidetabApi: typeof import('./sidetab/list.js') | null = null;
  const getSidetabViewMode = (): 'current' | 'all' | 'workspaces' => sidetabViewMode;
  const sidetabScope = () => getSidetabViewMode() === 'workspaces'
    ? { mode: 'workspaces' as const, expandedWorkspaceIds: [...expandedWorkspaceIds] }
    : undefined;
  // ⚠️ `as` 단언은 «null 로 좁혀지는» 흐름 분석을 푸는 것 — 값은 클로저(ensureSidetabAttachments) 안에서만 바뀐다.
  let sidetabAttachments: import('./sidetab/attach.js').SidetabAttachmentController | null = null as import('./sidetab/attach.js').SidetabAttachmentController | null;
  let workspaceInput: ReturnType<typeof import('./sidetab/workspace-input-controller.js').createWorkspaceInputController> | null = null;
  let refreshWorkspaceInputRows: typeof import('./sidetab/workspace-input-controller.js').refreshWorkspaceInputRows | null = null;
  let workspaceBroadcast: ReturnType<typeof import('./sidetab/workspace-broadcast.js').createWorkspaceBroadcast> | null = null;
  let pendingSidetabSwitch: string | null = null;
  const sidetabIdleGate = createIdleSidetabTickGate();
  const { subagentStatusMs } = loadTuiIdleCpuPolicy().busyTurn;
  let sidetabRefreshTimer: ReturnType<typeof setInterval> | null = null;
  let paintingCoordinatorFrame = false;
  const mouseResidue = new MouseResidueGuard();
  const replay: Key[] = [];
  let escapeSnapshot: { editor: InlineEditorState; status: string; focus: 'input' | 'log'; busy: boolean } | null = null;
  // Wakes readKey when a character held by the residue guard would otherwise wait for the next key.
  const residueWake: Key = { name: '', ctrl: false, shift: false, raw: '' };
  let residueTimer: ReturnType<typeof setTimeout> | null = null;
  let activity: string[] = [];
  let nowPending = false;
  // Only the typed assistant-text lane may preview in basic chat. Unclassified
  // child output stays in the explicit diagnostic log; neither is persisted here.
  let streamPreview: { sessionId: string; text: string; assistantText: boolean } | null = null;
  let agents: AgentDisplay[] = [];
  /** Rows of the last `/resume` list — `/resume <n>` picks from what the user saw. */
  let lastResumeRows: import('../session/index.js').SessionMeta[] | null = null;
  // The async refresh callback fills this holder; its declared property type stays valid in the input loop.
  const atFileInput: { current: ReturnType<typeof import('./input/at-picker.js').createAtPickerPanel> | null } = { current: null };
  // ELN-QUEUE-ITEM-CONTROLS: per-item queue panel (Up on an empty composer while items wait).
  let queuePanel: { selected: number } | null = null;
  let queuePanelViewing: QueuePanelViewing | null = null;
  // ELN-QUEUE-ITEM-CONTROLS: while an item popped via Enter is being edited in the composer,
  // auto-drain is held and recorded so remaining queued items cannot preempt the edit on turn end.
  let editingQueuedItem: { readonly id: string } | null = null;
  // NEXT-TUI-PROVIDER-PICKER-PLACEMENT: bare /provider opens this popup above the composer.
  let providerPicker: ReturnType<typeof import('./input/provider-picker.js').createProviderPickerPanel> | null = null;
  const isInternalWakeForeground = (): boolean => focus === 'input' && !sidetabFocused && !atFileInput.current?.isOpen
    && !sidetabAttachments?.hasModal() && !sidetabAttachments?.hasRemoteView();
  // TUI-MODEL-SWITCH-EASY: kind 'model-arg' = the `/model <partial>` choices (Tab completes · Enter switches to the highlighted one).
  let slashPicker: { query: string; candidates: SlashPickerCandidate[]; selected: number; kind?: 'model-arg' } | null = null;
  let slashPickerVisible = false;
  let stopConfirmationSelection: 0 | 1 | null = null;
  let stopConfirmationKind: 'turn' | 'long-shell' | null = null;
  // Shell-approval seam: prompt state, copy, and lifecycle live in ./shell-approval-session.js
  // so approval behavior edits stop widening the entry hotspot (P0-ENTRY-TS-HOTSPOT-SEAM).
  const shellApproval = createShellApprovalSession({
    setStatus: (line) => { status = line; },
    render: () => render(),
    timeoutMs: options.shellApprovalTimeoutMs,
    viewport: () => {
      const columns = Math.max(1, process.stdout.columns || 1);
      return {
        columns,
        rows: process.stdout.rows || 6,
        sidetabWidth: sidetabOpen && sidetabApi ? sidetabApi.sidetabWidthForTerminal(columns) : 0,
      };
    },
  });
  // SEAT-STATE-ENUM: an approval prompt on screen = WAITING_APPROVAL/APPROVAL_PENDING for els, reported from the prompt's own
  // lifecycle (open → settled), not from the prompt text. A second request while one is up does not open a prompt.
  const reportedApprovalDecision: typeof shellApproval.beginDecision = (command, callId, kind, windowMs) => {
    const opens = !shellApproval.active();
    const decision = shellApproval.beginDecision(command, callId, kind, windowMs);
    if (!opens || !shellApproval.active()) return decision;
    agentEvents.approval(true);
    return decision.finally(() => { if (!shellApproval.active()) agentEvents.approval(false); });
  };
  // Owner publish approval (public URL screen): the child sends the URL as a structured field; Enter hands «acknowledged» back and the
  // screen closes — the owner's decision itself is polled in the child. Logic and tests live in ./publish-approval-session.js.
  const publishApproval = createPublishApprovalHost({
    setStatus: (line) => { status = line; },
    render: () => render(),
    openUrl: (url) => openPublishApprovalUrl(url),
    columns: () => Math.max(1, (process.stdout.columns || 80) - (sidetabOpen && sidetabApi ? sidetabApi.sidetabWidthForTerminal(Math.max(1, process.stdout.columns || 1)) : 0)),
  });
  let interviewPreviousEditor: InlineEditorState | null = null;
  const interviewDraftText = () => interviewPreviousEditor?.text ?? '';
  const harnessAskUser = createHarnessAskUserSession({
    sessionId: () => id,
    canBegin: () => !tuiClosed && !shellApproval.active(),
    onBegin: () => { interviewPreviousEditor = input.editor; input.setText(''); focus = 'input'; },
    onSettled: () => { if (interviewPreviousEditor) input.setEditor(interviewPreviousEditor); interviewPreviousEditor = null; },
    setStatus: (line) => { status = line; },
    render: () => render(),
  });
  const activeShellCalls = new Map<string, NextTuiActiveShellCall>();
  const activeToolCalls = new Map<string, string>();
  let visibleToolActivity: ToolActivityRow[] = [];
  // TURN-PROGRESS-CAPSULE — main chat screen shows one encapsulated English status row while running (0 tool lines until Ctrl+O).
  let turnCapsuleLabel = 'request';
  let turnDelegationFailed = false;
  let turnStep: TurnProgressStep | undefined;
  /** TUI-STEER-ECHO-BELOW-LATEST-TOOL — the running turn's joined person lines and what the flow showed when each joined. */
  let steerJoinMarks: SteerJoinMark[] = [];
  /** Log view: where the running turn's next MessageBlocks anchor — the turn start, then each joined person row. */
  let turnBlockAnchor: number | null = null;
  // NEXT-TUI-TOOL-LOG-NOT-PINNED: reply-text offset at each tool start, and the settled turn's
  // tool rows anchored after its user message so they stay above the final answer.
  const toolTextOffsets = new Map<string, number>();
  // Every settled turn keeps its tool rows after its own user message, like classic's transcript.
  const settledTurnTools = new Map<string, { anchor: number; userContent: string; rows: ToolActivityRow[]; graph?: readonly GraphViewEvent[] }[]>();
  // TUI-ANSWER-VANISH-ON-TOOLCALL — pre-tool streamed lines a tool-round clear frame pulled off the
  // screen, kept as display-only rows under the turn's question (never persisted, never replayed to the model).
  const heldAnswerRows = new Map<string, { anchor: number; userContent: string; text: string }>();
  /** ELN-TRANSCRIPT-APPEND-ONLY — earlier rounds' text, still on screen in the live preview; moved to heldAnswerRows at settle. */
  const heldDuringTurn = new Map<string, { anchor: number; userContent: string; text: string }>();
  /** Every graph loop this session showed: settled turns first, then the running turn. */
  const sessionGraphViews = (): GraphLoopView[] => [...projectGraphLoopViews([
    ...(settledTurnTools.get(id ?? '') ?? []).flatMap((entry) => entry.graph ?? []), ...graphView.events]).values()];
  // GRAPH-VIEW-DETAIL-SIDETAB (개정 5): the detail panel lives in its own module; entry forwards keys and frames.
  const graphDetail = createGraphDetailController({ views: sessionGraphViews, render: () => render(), setStatus: (text) => { status = text; } });
  let settledInline: { key: string; map: Map<number, string[]> } | null = null;
  const shellActivitySnapshotRequest: { current: (() => boolean) | null } = { current: null };
  const pushNowRequest: { current: ((requestId: string) => boolean) | null } = { current: null };
  const pushNowCommit: { current: ((requestId: string) => boolean) | null } = { current: null };
  let shellEscSnapshotPending = false;
  let pushNowSnapshotPending = false;
  let pushNowRequestId: string | null = null;
  let pushNowPhase: 'checking' | 'committing' | null = null;
  const pushNowCommitting = (): boolean => pushNowPhase === 'committing';
  let pushNowRequestSerial = 0;
  let slashNavigated = false;
  let dismissedSlashDraft = '';
  const atAttachmentTokens = new Map<string, string>(options.contextAttachmentsForTest ?? []);
  let contextAttachmentArea: string[] = [];
  let contextAttachmentAreaVisible = false;
  let contextAttachmentPage = 0;
  let contextAttachmentScroll = 0;
  let contextAttachmentScrollStep = 1;
  let contextAttachmentScrollMax = 0;
  let contextAttachmentScrollPage = 1;
  let contextAttachmentScrollPages = 1;
  let atAttachmentOrdinal = 0;
  const clipboardAttachments = createContextRegistry();
  const refreshVisibleContextAttachmentArea = async (): Promise<void> => {
    if (!contextAttachmentAreaVisible) return;
    const branch = await import('./branches/context.js');
    const projection = branch.projectNextTuiContextArea(atAttachmentTokens, contextAttachmentPage, 1);
    contextAttachmentPage = projection.page;
    contextAttachmentArea = projection.lines;
    contextAttachmentScroll = 0;
  };
  // Tool-output fold state, keyed by message index; long tool output renders
  // collapsed and Enter/Tab/F in the log toggles the foldable block on screen nearest the
  // bottom of the last rendered scroll window.
  const expandedToolBlocks = new Set<number>();
  /** TOOL-RUN-FOLD — false: each run of consecutive tool calls is one line; true (ctrl+o or a click on a run line): per-call rows. Screen state only. */
  let toolRunsExpanded = false;
  /** The screen lines of the last frame — a click on a folded run line toggles `toolRunsExpanded`. */
  let lastFrameScreenLines: readonly string[] = [];
  /** NOTICE-FOLD-1LINE — notice rows opened by a click or the fold key, by row id (kept across renders and reloads). */
  const expandedNoticeRows = new Set<string>();
  /** The rows the last frame drew (display indexes) — a fold target's index resolves against these. */
  let lastFrameMessages: readonly SerializedMessage[] = [];
  let noticeOpenView: { from: readonly SerializedMessage[]; key: string; view: readonly SerializedMessage[] } | null = null;
  const messageBlockSessions = createMessageBlockSessionStore();
  let messageBlocks: MessageBlock[] = [];
  const turnEndMarkers = new Map<string, import('./chat/capsule-transcript.js').TranscriptMarker[]>();
  /** TUI-KEEP-TRANSCRIPT-ON-COMPACT — sessions compacted while shown here: their reloads keep the displayed rows. */
  const compactedDisplaySessions = new Set<string>();
  /** The rows to show after reloading `sessionId` from the store. A session compacted while on screen keeps every
   *  row already displayed (compaction shrinks the model context only); any other reload replaces as before. */
  /** The store summary row each session's display already handled (a merged display never holds the summary). */
  const handledStoreSummary = new Map<string, string>();
  /** TUI-DISPLAY-SNAPSHOT-RESTORE — the rows to paint when a session comes on screen (boot · restart relaunch · switch ·
   *  /resume): the transcript last shown for it, then anything newer in the store. Display only — the store is read. */
  const paintSessionRows = (sessionId: string, stored: readonly SerializedMessage[], at: string): SerializedMessage[] => {
    const restored = restoreDisplayFromSnapshot(sessionId, stored, sessionRoot());
    if (!restored) return [...stored];
    compactedDisplaySessions.add(sessionId);
    const known = newStoreSummaryId([], stored);
    if (known) handledStoreSummary.set(sessionId, known);
    debug.log('tui.transcript', 'display-snapshot-restored', { at, sessionId, restored: restored.restored, shown: restored.rows.length, stored: stored.length });
    return restored.rows;
  };
  const typingLatencyPolicy = loadTuiTypingLatencyPolicy();
  /** Save what the screen shows for the session on screen, when it differs from the store (a compaction was merged). */
  const saveDisplaySnapshot = (at: string): void => {
    if (!id || !compactedDisplaySessions.has(id)) return;
    try {
      const outcome = writeDisplaySnapshot(id, messages, loadSessionIncremental(id)?.messages ?? [], sessionRoot());
      if (outcome !== 'none') debug.log('tui.transcript', 'display-snapshot-saved', { at, sessionId: id, outcome, rows: messages.length });
    } catch { /* display snapshot is fail-open */ }
  };
  // ELN-TUI-TYPING-LATENCY — the end-of-turn snapshot (store read ⊕ every shown row serialized ⊕ a 24 MB write on the OP
  // seat) left the settle path: it runs settle_defer_ms later, and not while a new turn runs (that turn's settle
  // schedules it again). Exit and session switch still save at once.
  let displaySnapshotTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleDisplaySnapshot = (at: string): void => {
    if (displaySnapshotTimer !== null) clearTimeout(displaySnapshotTimer);
    displaySnapshotTimer = setTimeout(() => {
      displaySnapshotTimer = null;
      if (busy || tuiClosed) return;
      saveDisplaySnapshot(at);
    }, typingLatencyPolicy.displaySnapshot.settleDeferMs);
    displaySnapshotTimer.unref?.();
  };
  if (id && session) messages = paintSessionRows(id, session.messages, 'boot');
  // ELN-TUI-TYPING-LATENCY — a turn's message blocks (~170 ms apart) reload the store. The reload reads only the
  // appended rows (loadSessionIncremental), waits max(min gap, cost × multiplier) from the previous reload's END
  // (graphs/policies/tui-typing-latency.yaml) and always runs from a timer — never inside the child's line loop
  // (readLines), so keys and timers get their turn between reloads. The latest block still lands (trailing reload).
  let messageBlockReloadEndAt = -Infinity;
  let messageBlockReloadCostMs = 0;
  let messageBlockReloadTimer: ReturnType<typeof setTimeout> | null = null;
  const reloadForMessageBlock = (sessionId: string): void => {
    if (id !== sessionId || tuiClosed) return;
    const started = performance.now();
    loopWatchdog.phase('reload');
    try {
      session = loadSessionIncremental(sessionId);
      const reloaded = session ? displayAfterReload(sessionId, session.messages, 'message-block') : messages;
      observeTranscriptReload(messages, reloaded, 'message-block', sessionId);
      if (reloaded !== messages) vanishReload ??= 'session-reload';
      messages = reloaded;
    } finally {
      messageBlockReloadEndAt = performance.now();
      messageBlockReloadCostMs = messageBlockReloadEndAt - started;
      loopWatchdog.frame(messageBlockReloadCostMs);
      loopWatchdog.phase('idle');
    }
  };
  const scheduleMessageBlockReload = (sessionId: string): void => {
    if (messageBlockReloadTimer !== null) return;
    const wait = reloadWaitMs(typingLatencyPolicy, performance.now(), messageBlockReloadEndAt, messageBlockReloadCostMs);
    messageBlockReloadTimer = setTimeout(() => {
      messageBlockReloadTimer = null;
      reloadForMessageBlock(sessionId);
      if (busy) renderBusyCapped(); else render();
    }, wait);
  };
  const displayAfterReload = (sessionId: string, reloaded: SerializedMessage[] | undefined, at: string): SerializedMessage[] => {
    const merged = displayRowsAfterReload({ sameSession: id === sessionId, compacted: compactedDisplaySessions.has(sessionId),
      displayed: messages, reloaded: reloaded ?? [], knownSummaryId: handledStoreSummary.get(sessionId) });
    if (merged.compactedBy) {
      // TUI-KEEP-TRANSCRIPT-ON-TURN-START-COMPACT — the turn child compacted the store (no onCompact reaches here).
      handledStoreSummary.set(sessionId, merged.compactedBy);
      compactedDisplaySessions.add(sessionId);
      vanishReload = 'compaction';
      if (merged.compactionPoint >= 0)
        turnEndMarkers.set(sessionId, [...(turnEndMarkers.get(sessionId) ?? []),
          { afterMessageIndex: merged.compactionPoint, text: compactMarkerText(''), tone: 'dim' }]);
      debug.log('tui.transcript', 'compact-display-kept', { at, sessionId, kept: merged.keptMissing, shown: merged.rows.length, by: 'store-summary' });
    } else if (merged.keptMissing > 0 && !(id === sessionId && sameRows(merged.rows, messages))) debug.log('tui.transcript', 'compact-display-kept', { at, sessionId, kept: merged.keptMissing });
    // TUI-LONG-PASTE-SPIN — a reload that changed nothing keeps the very same array (every cache downstream hits).
    return id === sessionId && sameRows(merged.rows, messages) ? messages : merged.rows;
  };
  /** A same-session compaction: keep the shown rows, append the new ones and fold one marker at the compaction point. */
  const displayAfterCompaction = (sessionId: string, reloaded: SerializedMessage[] | undefined, compactStatus: string): SerializedMessage[] => {
    if (id !== sessionId) return reloaded ?? [];
    compactedDisplaySessions.add(sessionId);
    const handled = newStoreSummaryId([], reloaded ?? []);
    if (handled) handledStoreSummary.set(sessionId, handled);
    const merged = mergeDisplayAfterCompact(messages, reloaded ?? []);
    if (merged.compactionPoint >= 0)
      turnEndMarkers.set(sessionId, [...(turnEndMarkers.get(sessionId) ?? []),
        { afterMessageIndex: merged.compactionPoint, text: compactMarkerText(compactStatus), tone: 'dim' }]);
    debug.log('tui.transcript', 'compact-display-kept', { at: 'compact', sessionId, kept: merged.keptMissing, shown: merged.rows.length });
    return merged.rows;
  };
  let lastTurnEndStatus: { sessionId: string; text: string } | null = null;
  let messageBlockLevels = new Map<string, 0 | 1 | 2 | 3>();
  let messageBlockRawTexts = new Map<string, string>();
  let messageBlockAfterMessageIndexes = new Map<string, number>();
  const saveMessageBlockSession = (): void => {
    if (!id) return;
    messageBlockSessions.save(id, { blocks: [...messageBlocks], levels: new Map(messageBlockLevels),
      rawTexts: new Map(messageBlockRawTexts), afterMessageIndexes: new Map(messageBlockAfterMessageIndexes) });
  };
  const restoreMessageBlockSession = (sessionId: string): void => {
    const saved = messageBlockSessions.restore(sessionId);
    messageBlocks = saved.blocks;
    messageBlockLevels = saved.levels;
    messageBlockRawTexts = saved.rawTexts;
    messageBlockAfterMessageIndexes = saved.afterMessageIndexes;
  };
  const advanceMessageBlockDetail = (blockId: string): void => {
    if (!id) return;
    const block = messageBlocks.find((candidate) => candidate.id === blockId);
    if (!block) return;
    const level = nextMessageBlockDetailLevel(block, messageBlockLevels.get(block.id) ?? 0);
    messageBlockLevels.set(block.id, level);
    if (level === 3 && block.detail?.rawRef && !messageBlockRawTexts.has(block.id)) {
      const trace = resolveMessageBlockRawTrace(loadSession(id)?.messages ?? [], block);
      if (trace) messageBlockRawTexts.set(block.id, formatMessageBlockRawTrace(trace));
    }
    saveMessageBlockSession();
  };
  let logWindow: { start: number; rows: number; columns: number; bodyTop: number; leadingBlankRows: number; foldTargets: readonly ({ kind: 'message'; id: string; start: number; end: number } | { kind: 'tool'; index: number; part?: number; start: number; end: number })[] } = { start: 0, rows: 0, columns: 80, bodyTop: 1, leadingBlankRows: 0, foldTargets: [] };
  let lastFoldTargetKey: string | null = null;
  /** NOTICE-FOLD-1LINE — the queue items' structured facts (count · senders · ledger ids) for the notice turn by notice id. */
  const noticeHeadMeta = new Map<string, import('../chat/interjection.js').QueueNoticeMeta>();
  const keepNoticeHeadMeta = (noticeId: string, text: string, entries: readonly { id: string; msgId?: number }[]): void => {
    if (noticeHeadMeta.has(noticeId)) return;
    const items = entries.map((entry) => queue.get(entry.id));
    const facts = entries.map((entry, at) => ({ ...(entry.msgId === undefined ? {} : { msgId: entry.msgId }),
      ...(items[at]?.mail ? { sender: items[at]!.mail!.sender } : {}), ...(items[at]?.capsuleFailed ? { failed: items[at]!.capsuleFailed } : {}),
      // N03-SEED7-FOLD: carry urgent/mailIntent through so the idle-path seat-mail knock (no `from`) can still skip the fold.
      ...(items[at]?.urgent ? { urgent: true } : {}), ...(items[at]?.mailIntent ? { mailIntent: items[at]!.mailIntent } : {}) }));
    noticeHeadMeta.set(noticeId, queueNoticeMeta(facts, seatMailNoticeParts(text, items.flatMap((item) => item ? [item] : []))));
    if (noticeHeadMeta.size > 64) noticeHeadMeta.delete(noticeHeadMeta.keys().next().value!);
  };
  let pendingEcho: SerializedMessage | null = null;
  /** Expanded texts of submissions that held a paste chip (bounded · consumed when their turn starts). */
  const pastedSubmissions = new Set<string>();
  // Keyed by the trimmed text: a queued line replays through the composer, which trims what it submits.
  const rememberPastedSubmission = (text: string): void => {
    pastedSubmissions.add(text.trim());
    while (pastedSubmissions.size > 16) pastedSubmissions.delete(pastedSubmissions.values().next().value!);
  };
  let echoView: { messages: readonly SerializedMessage[]; echo: SerializedMessage; view: readonly SerializedMessage[] } | null = null;
  let pendingEchoStart = 0;
  const screenPaintCache = new ScreenPaintCache();
  let compactGeometry: { columns: number; rows: number; chatColumns: number; sources: string[] } | null = null;
  let compactReturnPending = false;
  const paintScreen = (lines: string[], cursorRow: number, cursorCol: number, columns: number, rows: number): void => {
    if (compactMode) compactPainter.beforeExternalPaint(rows);
    const region = openSynchronizedOutputRegion();
    const synchronized = region.outermost && !synchronizedOutputDisabledByEnv();
    const diff = screenPaintCache.diff(lines, columns, rows);
    let output = `${synchronized ? SYNCHRONIZED_OUTPUT_BEGIN : ''}\x1b[?25l`;
    if (diff.clear) output += '\x1b[H\x1b[2J';
    for (const { row, text } of diff.changedRows) output += `\x1b[${row + 1};1H\x1b[2K\x1b[0m${text}`;
    output += `\x1b[${cursorRow};${cursorCol}H\x1b[?25h${synchronized ? SYNCHRONIZED_OUTPUT_END : ''}`;
    try {
      process.stdout.write(output);
    } finally {
      region.close();
    }
    // ⌨️ TUI-TYPING-LAG-OBS — next TUI 의 칠은 이 paintScreen write 하나로 난다(render() 도
    // 최종적으로 여기를 지난다). 클래식의 tui-render-cache.ts:139 와 같은 칠 훅 — 이게 없으면
    // noteInputLagKey 로 쌓인 키가 1000ms ABANDON 로 버려져 tui.input-lag 줄이 0건이 된다.
    noteInputLagPaint();
  };
  const backgroundJobs = new BackgroundJobStatus(id);
  const backgroundSubscription: { stop?: () => void } = {};
  const capsuleSubscription: { stop?: (() => void) | null } = {};
  // [턴 근본 배선 #4b] B3 (CX-1 #89710/#90532/#90871 · always on): a running capsule's folded progress lines in the footer.
  const capsuleActivity = new CapsuleActivity(id ?? '');
  /** AUTOPILOT-TASK-GOAL-PIN — background agents pinned under their task goal until a turn has read the result. */
  const pinnedAgents = new PinnedAgents(id ?? '');
  const capsuleActivitySubscription: { stop?: (() => void) | null } = {};
  const healthSubscription: { stop?: () => void } = {};
  let healthSnapshot: import('./chat/self-health-status.js').NextTuiSelfHealthSnapshot | null = null;
  let observedSessionId: string | null = null;
  // TUI-NEXT-QUEUE-AND-WAKE — what is submitted while busy waits here (the classic FIFO state) and
  // leaves one item per settle. A200: a chat line is also handed to the running turn as a steer (joins the
  // next model request); Esc leaves what is still queued as the next turn by itself, not back in the prompt.
  const queue = createNextTuiQueue({ turnLifeLog: emitTurnLife });
  /** PASTE-QUEUE-EXPAND (CEO 12-01 09:5x): a person's line that waits — queue · steer · urgent steer · restart mirror —
   *  holds the paste's ORIGINAL text, never the composer chip. Expanding a chip releases its original (paste-fold
   *  `expand`), so a chip left in the queue row reached the model, the joined-steer ledger row and the drained turn as
   *  «[Paste #N · +K lines · full text]» alone (live: «只有占位符，未收到实际七行内容»). Expanded once, here, when the
   *  line is committed; every later reader (drain · interrupt · steer echo · mirror) reads the original. */
  const committedPersonText = (submitted: string): string => {
    const full = input.expandSubmission(submitted, [input.editor.text, ...queue.pendingTexts]);
    if (PASTE_CHIP.test(submitted)) {
      rememberPastedSubmission(full);
      debug.log('tui.paste', 'queue-expanded', { chars: full.length, lines: full.split('\n').length });
    }
    return full;
  };
  if (seatPassiveFlush) queue.setSeatIdle(!busy);
  // ELN-AGENT-EVENT-PROTOCOL residual (0.3.34 P0 · OP 결정 #136151): main wired only the busy flip — notice production
  // never reached the bridge (the cell's JUD-B HOLD note). Every producer funnels into queue.enqueueNotice, so one
  // wrap wires the whole real path (seat-mail, capsule-done, event-watch, ceo-ingress, sidetab, harness-child, graph-node).
  wireNoticeEvents(queue, agentEvents);
  let activeTurnRunId: string | null = null;
  const ceoNoticeRefs = new Map<string, CeoTurnRef>();
  // OP #122919 / JUD hold #122913 — the ACTUAL-INTAKE acknowledgements for dequeued notices:
  // the ceo ingress 👀 binds to a real turn accepting the notice as its input (notifyTurnIntake
  // from the dispatch site below), never to the queue's drain-time `delivered` transition
  // (that fires when the batch is handed to the caller that submits it — before acceptance).
  type TurnIntakeStatus = 'accepted' | 'failed' | 'cancelled';
  const turnIntakeListeners = new Set<(item: { id: string; status: TurnIntakeStatus; turn?: CeoAcceptedTurn }) => void>();
  const notifyTurnIntake = (id: string, status: TurnIntakeStatus, turn?: CeoAcceptedTurn): void => {
    for (const listener of turnIntakeListeners) {
      try { listener({ id, status, ...(turn ? { turn } : {}) }); } catch { /* a listener never breaks the intake dispatch */ }
    }
  };
  const onTurnIntake = (listener: (item: { id: string; status: TurnIntakeStatus }) => void): (() => void) => {
    turnIntakeListeners.add(listener);
    return () => { turnIntakeListeners.delete(listener); };
  };
  // Distinct sentinels: the loop owns them, nothing else reads them as keys.
  // queueWake is declared here, before the seat-mail watcher closes over it.
  const queueWake: Key = { name: '', ctrl: false, shift: false, raw: '' };
  // SEAT-GRACEFUL-QUIT-CONTROL (CX-12 #89832 · TC #89800/#89986): a seat-stop request exits the loop through this key
  // after the turn ended (quit · migrate) or after an abort (force). Ctrl+Q stays as the stuck-TUI rung, unchanged.
  const seatStopKey: Key = { name: '', ctrl: false, shift: false, raw: '' };
  // Only the resumed TUI can acknowledge a successful replacement, never the old process.
  const resumedRequest = process.env.ELANOUS_MIGRATE_SUCCESS_REQUEST;
  const resumedSession = process.env.ELANOUS_MIGRATE_SUCCESS_SESSION;
  delete process.env.ELANOUS_MIGRATE_SUCCESS_REQUEST;
  delete process.env.ELANOUS_MIGRATE_SUCCESS_SESSION;
  if (resumedRequest && resumedSession && id === resumedSession) {
    try { emitTurnLife('turn-life:seat-control-relaunch', { eventId: resumedRequest, sessionId: resumedSession, pid: process.pid, outcome: 'success' }); } catch { /* observation is fail-open */ }
  }
  let observeSeatHold = () => {};
  const offSeatStop = await (async () => {
    const [{ createSeatControl }, { writeSeatControlHandoff }, { requestTuiSelfRestart }, { join }] = await Promise.all([
      import('../seat/seat-control.js'), import('../seat/seat-control-handoff.js'),
      import('../capture/tui-self-report.js'), import('node:path')]);
    const seatControl = createSeatControl({
      checkpoint: async (mode) => {
        const seat = detectSeat(process.cwd())?.seat;
        // ELS-BATON-AUTO-ON-RESTART: the OP TUI hands the OP lease to the acting seat right before it stops
        // (the server takes it back when the next OP TUI in this pane reports its build). Best effort, never blocks the stop.
        if (isOpFaceSeat(seat) && process.env.ELANOUS_ELS_PANE && process.env.ELANOUS_ELS_SOCKET) {
          try {
            const { requestEls } = await import('../els/client.js');
            await requestEls(process.env.ELANOUS_ELS_SOCKET, { op: 'baton', action: 'auto-hand', reason: `seat-stop ${mode}`, exclude: [process.pid] }, 3_000);
          } catch { /* the pane-exit hook and update-all still hand it */ }
        }
        if (!seat || !id) return;
        await writeSeatControlHandoff(join(effectiveInstanceRoot(), 'seat-control'), driver.liveRequestId(),
          { seat, sessionId: id, mode, createdAt: new Date().toISOString() });
      },
      exit: () => { injectKey(seatStopKey); },
      // CX-12 #90980 + JUD-B #38765 ⓜ: the requestId of the stop that owns the door rides as a structured field
      // (no string parsing). The driver pins it at registration — a refused duplicate never rewrites it.
      migrate: (sessionId) => { const requestId = driver.liveRequestId(); requestTuiSelfRestart(`seat-stop:migrate:${sessionId}`, Date.now(), requestId ? { requestId } : undefined); injectKey(seatStopKey); },
      abort: () => { turnAbort?.abort(); },
    });
    const driver = createSeatStopDriver({ control: seatControl, busy: () => busy,
      capsulesActive: () => activeShellCapsules.size > 0 });
    seatStopRef.current = driver;
    const holdSeat = detectSeat(process.cwd())?.seat;
    const observeHold = () => {
      if (!holdSeat) return;
      try { writeTurnHold(effectiveInstanceRoot(), holdSeat, driver.queueHold(Date.now(), queue.count)); } catch { /* observation is fail-open */ }
    };
    const holdObserver = createTurnHoldObserver(observeHold);
    observeSeatHold = holdObserver.tick;
    const unregister = setSeatStopHandler(async (request) => {
      // JUD-B #38765 ⓜ: the driver owns the live requestId (pinned per request, restored on refusal) — this handler never writes it.
      const result = await driver.request(request, id ?? undefined);
      try { emitTurnLife('turn-life:seat-stop-requested', { requestId: request.requestId, mode: request.mode, busy, result, turnId: id ?? null }); } catch { /* observability is fail-open */ }
      holdObserver.sampleNow();
      return result;
    });
    return () => { observeSeatHold = () => {}; if (holdSeat) { try { writeTurnHold(effectiveInstanceRoot(), holdSeat, null); } catch {} } unregister(); };
  })();
  const offSeatModel = (() => {
    const driver = createSeatModelDriver({
      busy: () => busy,
      apply: async (request, appliesAt) => {
        if (!id) return 'missing-session';
        try {
          const { parseSessionProvider, setSessionProvider } = await import('../tui-client/session-provider.js');
          const selection = parseSessionProvider(request.provider, request.model);
          // SEAT-MODEL-DESIRED: a wake from `eln seat model` converges from the world ledger (preflight included — the message
          // only wakes); any other request (`eln seat provider`) applies as before and is reported as observed.
          const converge = await import('../tui-client/seat-model-converge.js');
          const fromLedger = await converge.convergeFromWake(id, selection);
          if (fromLedger.kind === 'refused') {
            status = `외부 모델 선택 보류: ${fromLedger.reason} · 지금 모델 유지`;
            render();
            return 'failed';
          }
          if (fromLedger.kind === 'none') {
            setSessionProvider(id, selection);
            converge.noteSeatModelApplied(id, selection);
          }
          const chosenModel = selection.model ?? selection.provider;
          status = `외부 모델 선택: ${selection.provider}/${chosenModel} · 다음 턴부터 적용`;
          refreshHandTitle('external-provider');
          try { emitTurnLife('turn-life:seat-provider-applied', { requestId: request.requestId, provider: selection.provider, model: selection.model ?? null, appliesAt, sessionId: id }); } catch { /* observability is fail-open */ }
          render();
          return 'applied-next-turn';
        } catch {
          return 'failed';
        }
      },
      onQueued: (request) => {
        const chosenModel = request.model ?? request.provider;
        status = `외부 모델 선택 대기: ${request.provider}/${chosenModel} · 현재 턴 종료 후 적용`;
        try { emitTurnLife('turn-life:seat-provider-queued', { requestId: request.requestId, provider: request.provider, model: request.model ?? null, sessionId: id ?? null }); } catch { /* observability is fail-open */ }
        render();
      },
    });
    seatModelRef.current = driver;
    const unbind = setSeatModelHandler((request) => driver.request(request));
    return () => {
      if (seatModelRef.current === driver) seatModelRef.current = null;
      unbind();
    };
  })();
  // SEAT-INPLACE-UPDATE (대표 11-25 20:4x): a coordinator/leader seat moves to a new install in this pane at an idle turn
  // boundary (no rail pane close/new); volatile state rides a carry file, durable files are diffed after the switch.
  // FU: caps carried across an in-place update land here first; their owners read them when they are declared.
  const carriedCaps: Record<string, number> = {};
  const offSeatInPlace = await (async (): Promise<() => void> => {
    try {
      const [wire, runState, { requestTuiSelfRestart }, { getSessionProvider }, ap, wake, shadow] = await Promise.all([
        import('./seat-inplace-wire.js'), import('../pty-shell/tui-run-state.js'), import('../capture/tui-self-report.js'),
        import('../tui-client/session-provider.js'), import('../session-autopilot/autopilot.js'),
        import('../skills/tools/schedule-wakeup.js'), import('../res-policy/shadow-cards.js')]);
      const seat = detectSeat(process.cwd())?.seat ?? null;
      const { IN_PLACE_SEATS } = await import('../seat/inplace-update.js');
      if (!seat || !IN_PLACE_SEATS.includes(seat)) return () => {};
      const build = runState.runningBuild();
      const installRoot = process.env.ELANOUS_INPLACE_INSTALL_ROOT || runState.defaultInstallRoot();
      // A checkout run (dev tree) is never «behind the install» unless the test universe points it at an install root.
      if (build.source === 'checkout' && !process.env.ELANOUS_INPLACE_INSTALL_ROOT) return () => {};
      const { spawnSync } = await import('node:child_process');
      const hqRoot = process.env.ELANOUS_HQ_ROOT || joinPath((await import('node:os')).homedir(), 'elanous-hq');
      const ports: import('./seat-inplace-wire.js').SeatInPlacePorts = {
        seat, sessionId: () => id, carryRoot: effectiveInstanceRoot(), installRoot,
        runningCommit: build.sha || null,
        installedCommit: () => runState.readCurrentInstallRecord(installRoot).sha ?? null,
        busy: () => busy, capsulesActive: () => activeShellCapsules.size > 0,
        draft: () => input.editor.text, setDraft: (text) => { input.setText(text); },
        lastHumanKeyAt: () => tuiLastHumanKeyAt(),
        // SEAT-QUEUE-PRIORITY-LANES ⑥ — every logical item with its msgId (a ledger seat mail is left to the ledger).
        queueItems: () => (queue.logicalItems ?? queue.items).map((item) => ({ kind: item.kind, text: item.text, ...(item.source ? { source: item.source } : {}),
          ...(typeof item.msgId === 'number' ? { msgId: item.msgId } : {}) })),
        enqueuePerson: (text) => { queue.enqueue(text); },
        enqueueNotice: (text, source) => { queue.enqueueNotice(text, source as Parameters<typeof queue.enqueueNotice>[1], { occurredAt: Date.now() }); },
        provider: (sessionId) => getSessionProvider(sessionId),
        durableFiles: (sessionId) => ({
          wakeups: wake.seatWakeupFile(seat, sessionId, hqRoot),
          autopilot: ap.autopilotStateFile(process.cwd()),
        }),
        releaseWindow: () => shadow.releaseWindowGuard(new Date(), []),
        probe: (entry) => { try { return spawnSync(process.execPath, [entry, '--version'], { stdio: 'ignore', timeout: 20_000 }).status === 0; } catch { return false; } },
        leave: (sessionId) => { requestTuiSelfRestart(`seat-inplace-update:${sessionId}`, Date.now()); injectKey(seatStopKey); },
        heldNotices: () => heldNotices.map((n) => ({ text: String((n as { text?: unknown }).text ?? ''), source: 'held' })).filter((n) => n.text.length > 0),
        caps: (): Record<string, number> => (handBlockPullAt !== undefined ? { handBlockPullAt } : {}),
        restoreCaps: (caps) => { Object.assign(carriedCaps, caps); },
        card: (body) => { try { const store = openMsgStore(defaultMsgStorePath()); try { store.post({ from: seat, to: 'OPC', kind: 'coord', intent: 'alert', body }); } finally { store.close(); } } catch (error) { debug.log('seat.inplace-update', 'card-failed', { error: String(error).slice(0, 160) }); } },
      };
      wire.restoreSeatCarry(ports);
      const memo = { failed: new Set<string>(), probeFailures: new Map<string, number>(), leaving: false };
      const timer = setInterval(() => { try { wire.seatInPlaceTick(ports, memo); } catch (error) { debug.log('seat.inplace-update', 'tick-failed', { error: String(error).slice(0, 160) }); } }, wire.INPLACE_POLL_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    } catch (error) {
      debug.log('seat.inplace-update', 'wire-failed', { error: String(error).slice(0, 200) });
      return () => {};
    }
  })();
  // OBSERVE-TURN-EVENT-LIFECYCLE — 방금 꺼낸 재생 턴의 문 라벨(startChatTurn 관측이 텍스트로 대조해 읽는다).
  let turnStartLabel: { door: string; text: string; source?: string; itemId?: string; eventId?: string | number } | null = null; // 출처: #38804 — msgId(number)가 사슬 값으로 그대로 흐른다
  // IDLE-WAKE-SINGLE-DOOR — self-pull, graph, mail, and the event bundle knock here.
  const idleWakeDoor = createIdleWakeDoor({
    busy: () => busy,
    injectKey: (key) => injectKey(key as Key),
    queueWake,
    log: (event, data) => { debug.log('queue', event, data); },
    turnLifeLog: emitTurnLife,
  });
  /** CAPSULE-C2: notices a person's Enter displaced before their ledger opened — they go first at the next offer. */
  // CAPSULE-C2-FU: FIFO, not one slot — a second displaced notice never overwrites the first.
  const heldNotices: QueuedExternalEventOne[] = [];
  // A dequeued notice remains pending while its wire import is in flight.
  let noticesInFlight = 0;
  let doorHumanFirst: () => string | null = () => null;
  // TURN-FIELD-BUG-5: the key that submitted the last person turn is not «typing» once that turn ended.
  let humanTurnKeyAt = 0;
  const draftKeyClock = createDraftKeyClock();
  const draftLastHumanKeyAt = () => draftKeyClock(input.editor.text, tuiLastHumanKeyAt(), Date.now());
  // CAPSULE-FLAGS-REMOVE-DEFAULT: the one door is always on (the flag-off branches below go in R1b).
  {
    doorHumanFirst = () => humanFirstDetail({ draft: () => input.editor.text, unreadKeys: tuiPendingKeyCount,
      lastHumanKeyAt: draftLastHumanKeyAt, now: Date.now, lastHumanTurnKeyAt: () => humanTurnKeyAt });
    entryDoor = createEntryTurnDoor({
      humanFirst: () => doorHumanFirst(),
      // CAPSULE-C2-FU: a person's queued line is not held for human-first (only notices · wakes are).
      nextIsHuman: () => queue.peekActionableKind() === 'user',
      // A ring at a turn end goes back through the key loop (never re-entrant inside setBusy).
      onOffer: (reason) => { if (reason === 'turn-end') injectKey(queueWake); else { queueIdleWatchdog.noteDispatch(); dispatchQueued(); } },
      // TC rule (OBSERVE-TURN-LIFE-DIAG-COMPLETE): every door step is a turn-life event; `token` correlates reserve → end.
      log: (event, data) => { try { emitTurnLife(`turn-life:${event}`, { stage: 'C2', ...data }); } catch { /* observability is fail-open */ } },
    });
    debug.log('turn-door', 'door-on', {});
  }
  // SEAT-NOTICE-BOOT-RACE (P0): a boot-wake opens the notice turn before the person has
  // said anything, and their first words were then absorbed as a steer into that auto
  // turn — the reply turn vanished. Until the person's first own turn starts, the
  // boot-wake is refused (logged) and the idle-stall still sends the item unattended.
  let personTurnStarted = false;
  // PULL-KNOCK-HAND-GATE (P0 11-25): a hand seat restarted by a rail/update-all is never typed into, so the
  // person-first gate alone kept it idle forever. The gate also opens after any finished turn, or — hand seats
  // only — once 90 s pass after ready with no person key. Leader/OP/human-led seats keep the person-first rule.
  const seatGateReadyAt = Date.now();
  // HUMAN-INPUT-FIRST ① (CEO P0 11-30): the person-first steer hold is a BOOT-WINDOW rule only — after it a person's line
  // steers the running auto turn (live 11:51: the hold never lifted on the auto-driven OP seat and lines waited minutes).
  const personSteerHeldByBoot = (): boolean => bootGuardHolds({ personTurnStarted, turnCompletedSinceBoot,
    readyAt: seatGateReadyAt, now: Date.now() });
  // HUMAN-INPUT-FIRST ② — the queued person lines (and the one handed to the next turn until that turn starts) are
  // mirrored per pid, so a loop hard-stall restart (execve · same pid · --resume) re-queues them instead of losing them.
  const personQueuePath = personQueueFile(elanousStateRoot(), process.pid);
  let personLineInFlight: string | null = null;
  // Waiting person lines go out TOGETHER after an automatic turn (or after boot/restart) — the person waited behind machine
  // work. After the person's own turn they keep the FIFO one-turn-each contract (OP #129544 ③).
  let bundleWaitingPersonLines = true;
  let personMirrorEmpty = true;
  const mirrorPersonQueue = (): void => {
    const queued = queue.items.filter((item) => item.kind === 'user').map((item) => item.text);
    const texts = personLineInFlight === null ? queued : [personLineInFlight, ...queued];
    // Notices enqueue far more often than people type: an empty mirror stays untouched (no fs call per mail).
    if (texts.length === 0 && personMirrorEmpty) return;
    personMirrorEmpty = texts.length === 0;
    writePersonQueue(personQueuePath, id ?? '', texts);
  };
  {
    const restored = id ? takePersonQueue(personQueuePath, id) : [];
    for (const text of restored) queue.enqueue(text);
    if (restored.length > 0) {
      debug.log('tui.next', 'person-queue-restored', { count: restored.length, lengths: restored.map((text) => text.length) }, { level: 'warn' });
      mirrorPersonQueue();
    }
  }
  personLineInFlightClear = () => { if (personLineInFlight !== null) { personLineInFlight = null; mirrorPersonQueue(); } };
  queue.onEnqueued(() => { mirrorPersonQueue(); });
  queue.onTransition((item) => {
    if (item.kind !== 'user' || item.status === 'queued') return;
    debug.log('tui.next', 'person-queue-left', { id: item.id, reason: personQueueLeftReason(item), length: item.text.length });
    mirrorPersonQueue();
  });
  const seatGateHand = (() => {
    try {
      const seat = detectSeat(process.cwd())?.seat ?? null;
      const { loadDeclaredSeatRoles } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
      return isHandSeat(seat, loadDeclaredSeatRoles());
    } catch { return false; }
  })();
  if (seatGateHand) handPregateAfterTurn = () => {
    void import('../worker/capsule-pregate.js')
      .then(({ pregateHandTurnEnd }) => pregateHandTurnEnd(process.cwd()))
      .catch(error => debug.log('pregate.birth', 'hand-hook-failed', { error: String(error) }, { level: 'warn' }));
  };
  const seatPullGate = (): PullGateVerdict => pullGateOpen({
    personTurnStarted, turnCompletedSinceBoot, handSeat: seatGateHand,
    readyAt: seatGateReadyAt, lastTypedAt: tuiLastHumanKeyAt(), now: Date.now(),
  });
  // ELN-SEAT-IDLE-QUEUE-STALL — a knock can be dropped (busy · terminal not raw yet) or never sent (boot plan item):
  // the watchdog reads «idle ∧ queued» itself and wakes the same door key, with an event, after N seconds.
  const queueIdleWatchdog = createQueueIdleWatchdog({
    now: () => performance.now(),
    idle: () => !busy && !tuiClosed && queuePanel === null && editingQueuedItem === null && doorHumanFirst() === null,
    // 11-25 OP deaf: held mail on an IDLE seat is a stall too — the watchdog releases it as one digest (releaseHeld).
    queued: () => queue.autoDispatchCount + heldNotices.length,
    releaseHeld: () => finishFirst.forceRelease(),
    wake: (event) => {
      // SEAT-NOTICE-BOOT-RACE: the person has had no turn yet — refuse the boot-wake so
      // their first words are not steered into a notice turn that opened before them.
      // The watchdog logs boot-wake-refused; the 5 s idle-stall still sends the item
      // when the seat stays unattended, and the first settle dispatches it when attended.
      if (event === 'boot-wake' && !seatPullGate().open) {
        debug.log('tui.next', 'boot-wake-person-first', { count: queue.count });
        return false;
      }
      return injectKey(queueWake);
    },
    log: (event, data) => { debug.log('queue', event, data, { level: 'warn' }); },
    stallMs: options.queueIdleStallMs ?? QUEUE_IDLE_STALL_MS,
  });
  onBusyFlip = () => { queueIdleWatchdog.noteTurnBoundary(); };
  queue.onEnqueued(() => { queueIdleWatchdog.noteQueued(); });
  let queueIdleTimer: ReturnType<typeof setInterval> | null = null;
  idleWakeDoor.register({ id: 'self-pull' });
  idleWakeDoor.register({ id: 'graph-node' });
  idleWakeDoor.register({ id: 'seat-mail' });
  idleWakeDoor.register({ id: 'external-event' });
  // [턴 근본 배선 #4a] B1: an unregistered source is refused by knock() — the capsule-done doorbell must be on the list.
  idleWakeDoor.register({ id: 'capsule-done' });
  idleWakeDoor.register({ id: 'event-watch' });
  // [턴 근본 배선] OP-CHANNEL-INGRESS ③ — the ceo ingress doorbell: an authenticated CEO frame
  // queued as this session's turn input knocks the same one idle door.
  idleWakeDoor.register({ id: 'ceo-ingress' });
  // [턴 근본 배선 #3] C3 (CC-4 #89716 · always on since CAPSULE-FLAGS-REMOVE-DEFAULT): one owner per seat mail, shared
  // by the watcher and the plan — the modules' own default instances are for tests only (CC-4 #90942).
  const seatMailAdapter: SeatMailAdapter | null = createSeatMailAdapter({ log: (event, data) => { debug.log('seat-mail', event, data); } });
  // SEAT-QUIET (SEAT-MAIL-WAKE-CROWN-COS-ONLY · SEAT-GOAL-CONTINUE-SWITCH · 대표 12-19) — per-seat switches (graphs/policies/seat-quiet.yaml ⊕
  // ops-value ledger). A mail that does not wake the seat never becomes a queue row or a plan item: it is held here and rides the
  // next turn's input as one «결정 필요 n · 목록» block. A person's input is untouched (always at once).
  const seatQuietSeat = detectSeat(process.cwd())?.seat ?? null;
  const seatQuietPolicy = () => loadSeatQuietPolicy();
  const seatQuietMail = createSeatQuietMail({ policy: seatQuietPolicy, log: (event, data) => { debug.log('seat.quiet', event, data); } });
  const { coordinatorWakeSeat } = await import('../tui-client/next-wakeup.js');
  const coordinator = process.env.ELANOUS_HARNESS_ROLE?.trim() ? undefined : coordinatorWakeSeat(seatQuietSeat);
  const seatMailWakeFilter: typeof seatQuietMail.wakeFilter = (seat, message) =>
    (!!coordinator && !busy && seat === coordinator) || seatQuietMail.wakeFilter(seat, message);
  // REMOTE-SEAT-MAIL-HQ (0.4.4 P0) — a remote seat (the wrapper mark ELANOUS_HQ_ELN · a fact in its seat folder) keeps HQ as its
  // one mail ledger: inbox = the HQ nexus stream, receipts/acks/posts = the ssh door, HQ away = local outbox ⊕ banner ⊕ replay.
  // This host's ledger is neither read nor written for the seat's mail (no split brain). null = a local seat, unchanged.
  const remoteMail = (() => {
    try {
      const { remoteHandHqEln } = require('../kit/remote-hand/hq-ledger.js') as typeof import('../kit/remote-hand/hq-ledger.js');
      const hqEln = remoteHandHqEln();
      if (!hqEln) return null;
      const { resolveSeatId } = require('./seat-mail-boot.js') as typeof import('./seat-mail-boot.js');
      const seat = resolveSeatId(process.cwd());
      if (!seat) return null;
      const mod = require('../kit/remote-hand/hq-mail-client.js') as typeof import('../kit/remote-hand/hq-mail-client.js');
      (require('../kit/remote-hand/cli-forward.js') as typeof import('../kit/remote-hand/cli-forward.js')).refreshAdoptedWrapper(hqEln);
      const client = mod.liveHqMailClient(seat, hqEln);
      mod.setActiveHqMailClient(client);
      client.start();
      debug.log('remote-hand.mail', 'wired', { seat });
      // Own posts this host's ledger trapped before this fix → HQ once (marker file · unreachable = retried next boot).
      void (async () => {
        try {
          const replay = require('../kit/remote-hand/trapped-mail-replay.js') as typeof import('../kit/remote-hand/trapped-mail-replay.js');
          const { liveHqMailPolicy } = require('../kit/remote-hand/hq-mail-policy.js') as typeof import('../kit/remote-hand/hq-mail-policy.js');
          const { callHqTool } = require('../kit/remote-hand/hq-ledger.js') as typeof import('../kit/remote-hand/hq-ledger.js');
          const { hostname } = require('node:os') as typeof import('node:os');
          const paths = replay.liveTrappedPaths();
          const sinceMs = Date.now() - liveHqMailPolicy().trappedReplayMaxAgeMs;
          const marker = replay.fileReplayMarker(paths.markerPath);
          const rows = replay.selectTrapped(replay.readLocalRows(paths.msgPath, new Date(sinceMs).toISOString()), { replayed: marker.read(), sinceMs, seat });
          if (rows.length === 0) return;
          const outcome = await replay.replayTrapped(rows, { host: hostname().split('.')[0] ?? 'remote', marker,
            post: (_row, args) => callHqTool(hqEln, 'msg_post', args, { surface: 'tui' }) });
          debug.log('remote-hand.mail', 'replay-trapped', { seat, planned: outcome.planned, replayed: outcome.replayed.length, refused: outcome.refused.length, stoppedAt: outcome.stoppedAt }, { level: 'info' });
        } catch (error) { debug.log('remote-hand.mail', 'replay-trapped-failed', { seat, error: String(error).slice(0, 200) }, { level: 'warn' }); }
      })();
      const { callHqTool } = require('../kit/remote-hand/hq-ledger.js') as typeof import('../kit/remote-hand/hq-ledger.js');
      const { liveHqMailPolicy } = require('../kit/remote-hand/hq-mail-policy.js') as typeof import('../kit/remote-hand/hq-mail-policy.js');
      const rest = (req: HqMailRestRequest) => callHqTool(hqEln, HQ_MAIL_REST, req, {
        surface: 'tui', ...(req.op === 'sweep' ? {} : { signal: AbortSignal.timeout(liveHqMailPolicy().connectTimeoutMs) }),
      });
      return { seat, client, rest };
    } catch (error) {
      debug.log('remote-hand.mail', 'wire-failed', { error: String(error).slice(0, 200) }, { level: 'warn' });
      return null;
    }
  })();
  // Mail → decomposition → plan: the active plan item is a seat-mail notice in this queue (banner-less internal turn).
  // A remote seat has no plan: the plan reads this host's ledger, and its per-message notices come from the HQ inbox below.
  if (!remoteMail) try {
    const { createSeatMailPlanRuntime, createSeatPlanTurnLink, seatTaskQueueFromPromptQueue, resolveSeatId } = await import('./seat-mail-boot.js');
    const planSeat = options.seatPlanBootForTest;
    const recipient = resolveSeatId(planSeat?.cwd ?? process.cwd());
    const clockWriter = createLedgerReceiptWriter();
    const booted = createSeatMailPlanRuntime({ cwd: planSeat?.cwd ?? process.cwd(), ...(planSeat ? { deps: { home: planSeat.home } } : {}),
      queue: seatTaskQueueFromPromptQueue(queue, (messageId, eventId) => {
        if (recipient) clockWriter.recordStarted?.({ messageId, recipient, eventId });
      }), ...(seatMailAdapter ? { mailAdapter: seatMailAdapter } : {}), wakeFilter: seatMailWakeFilter });
    if (booted.runtime) { seatPlan = booted.runtime; seatPlanLink = createSeatPlanTurnLink(booted.runtime); seatMailHeader = booted.header; }
  } catch { /* boot goes on without a plan */ }
  // #38031 (ELN-CHILD-NOTICE) — 사이드탭 미션 종결 알림 생산자(같은 (source,text) 중복 적입 억제).
  // INBOX-1D — 버스(bus.publish)·큐 노티스·미드턴 박스가 같은 중복 판정을 쓰는 공유 게이트(세션 수명).
  const noticeDedupe = createNoticeDedupeGate();
  const childNotices = createChildNoticeProducers(queue, { dedupe: noticeDedupe });
  // OP #106762 ⓐ — 턴 중 이벤트가 배수돼 모델 입력에 실리면, 같은 사건의 대기 큐 노티스를 원본에서 지운다
  // (같은 msgId 는 세션 동안 한 번 · fail-open: 이미 떠난 항목은 조용히 넘어간다).
  const removeQueuedNotice = (match: { source: string; msgId?: number; text?: string; capsuleId?: string; reason?: string }): number => {
    if (match.source === 'capsule-done' && match.capsuleId) return queue.removeCapsuleDoneNotice(match.capsuleId) ? 1 : 0;
    // SEAT-QUEUE-PRIORITY-LANES ① — every logical mail, not only the physical slot heads (a steered mail inside a
    // five-mail slot was never cancelled and opened a second turn: OP 20 of 37 · 11-30).
    const wanted = queuedNoticesMatching(queue, match);
    let removed = 0;
    for (const item of wanted) {
      try { queue.cancel(item.id, match.reason ?? 'mid-turn-carried'); removed += 1; } catch { /* fail-open */ }
    }
    return removed;
  };
  type SeatMailSteerSource = { msgId: number; from: string; intent?: string | null; crownDirective?: string | null; originKind?: string | null; viaLedger?: boolean };
  const steerRequest: { current: ((steerId: string, text: string, urgent?: boolean, seatMail?: SeatMailSteerSource, attachments?: readonly { path: string; token?: string }[]) => boolean) | null } = { current: null };
  const steerRetract: { current: ((steerIds: readonly string[]) => void) | null } = { current: null };
  let steerSerial = 0;
  /**
   * JUD-B #129006: steer handle → ledger msgId for seat mail offered to the running child turn. The parent-local
   * mid-turn box is drained only by an in-process core turn; a Next TUI turn runs in the child, so busy-turn mail goes
   * over the same steer IPC a typed line uses (never urgent — no sender preempts). Applied → the queued notice is
   * carried (the watcher settles it at the turn end); not applied → the notice stays queued for the next turn.
   */
  const mailSteers = new Map<string, number>();
  // #38031 — 자리 우편 도착 감시(기본 15초 폴링 · 첫 관측은 기준선만). notice 는 이 큐에 그대로.
  // MF(r3): 핸들을 변수로 보존해야 showNextTui 종료(finally)에서 stop() 할 수 있다 — 버리면 TUI 를 닫아도 15초 폴링이 남는다.
  // Seat mail that lands during a turn stays a queued notice. The idle door (queueWake after settle)
  // opens it as the next turn; it is not offered to the running turn as a steer (#38193).
  // SEAT-INBOX B1-C — one notice per message (msgId) · receipts delivered (enqueue) · seen (queue delivered).
  // AUTOPILOT-DYNAMIC-GOAL-FEED — set once the autopilot controller section below has run (no-op until then).
  let noteAutopilotMailImpl: (arrivals?: readonly import('./seat-mail-arrival.js').SeatMailArrivalInfo[]) => void = () => {};
  const noteAutopilotMail = (arrivals?: readonly import('./seat-mail-arrival.js').SeatMailArrivalInfo[]): void => { try { noteAutopilotMailImpl(arrivals); } catch { /* fail-open */ } };
  // HAND-RAISE-REPLY-GATE ⊕ HAND-RAISE-LADDER — a ✋ NEED HUMAN mail closes only on an outcome (resolve · reject · escalate ·
  // reply) on the ledger, never on the turn's ack: 5 min open here → one P0 item (≥3 of one shape → one «change the rule»
  // item). Every tick also runs the federation ladder sweep for the hands this seat sent or holds: 10 min without an
  // outcome → the receiver's parent (hand → space coordinator → HQ → CEO card ⊕ CLAUDE-OP copy). Ledger-only, idempotent.
  const withLedger = <T>(fn: (store: ReturnType<typeof openMsgStore>) => T): T => {
    const store = openMsgStore(defaultMsgStorePath());
    try { return fn(store); } finally { store.close(); }
  };
  let hqGateFacts: MailSweepResult | null = null;
  let hqQueueFacts: QueueFacts | null = null;
  let pendingReset: { at: string; counts: ResetCounts } | null = null;
  let resetReportRunning = false;
  const hqRestError = (error: unknown): void => { debug.log('remote-hand.mail-rest', 'request-failed', { error: String(error).slice(0, 200) }); };
  const sendResetDone = async (): Promise<void> => {
    const pending = pendingReset;
    if (!pending || !remoteMail || resetReportRunning) return;
    resetReportRunning = true;
    try {
      await remoteMail.rest({ op: 'reset-done', ...pending });
      if (pendingReset === pending) pendingReset = null;
    } catch (error) { hqRestError(error); }
    finally { resetReportRunning = false; }
  };
  const queuedMailIds = () => queue.logicalItems.flatMap((item) =>
    item.source === 'seat-mail' && item.msgId !== undefined ? [item.msgId] : []);
  const handClosed = (q: Parameters<typeof handRaiseClosedOn>[1]): boolean =>
    remoteMail ? hqGateFacts?.handsClosed.includes(q.msgId) === true : withLedger((store) => handRaiseClosedOn(store, q));
  const handRaiseGate = createHandRaiseReplyGate({
    now: () => Date.now(),
    closed: handClosed,
    surface: (line) => {
      queue.enqueueNotice(line, 'seat-mail', { urgent: true, mailClass: 'P0', mailIntent: 'decision' });
      pushNotice(line);
      if (!busy) idleWakeDoor.knock('seat-mail');
      render();
    },
    log: (event, data) => { debug.log('tui', event, data); },
  });
  // MSG-WAIT-CONTRACT ④ — a received question/decision (not a ✋) stays open until this seat posts back to its sender;
  // 10 min open → one P0 item at the top of the queue. Same machinery, its own line and `msg.question.*` log prefix.
  const questionGate = createHandRaiseReplyGate({
    now: () => Date.now(),
    closed: (q) => remoteMail ? hqGateFacts?.questionsClosed.includes(q.msgId) === true : withLedger((store) => (require('../msg/msg-wait-contract.js') as typeof import('../msg/msg-wait-contract.js')).questionAnsweredOn(store, q)),
    surface: (line) => {
      queue.enqueueNotice(line, 'seat-mail', { urgent: true, mailClass: 'P0', mailIntent: 'decision' });
      pushNotice(line);
      if (!busy) idleWakeDoor.knock('seat-mail');
      render();
    },
    log: (event, data) => { debug.log('tui', event, data); },
    // MSG-PENDING-QUESTION-STALE — answered/acked/dismissed after it surfaced: take the banner and its queued item back.
    retract: (line, open) => {
      removeQueuedNotice({ source: 'seat-mail', text: line, reason: 'question-closed' });
      const head = safeStatusText(`❓ ${open.sender} asked #${open.msgId} `);
      notices = notices.filter((row) => !row.startsWith(head));
      render();
    },
  }, { surfaceAfterMs: 10 * 60_000, bulk: false, eventPrefix: 'msg.question',
    surfaceLine: (sender, waitedMs, msgId) => (require('../msg/msg-wait-contract.js') as typeof import('../msg/msg-wait-contract.js')).questionResurfaceLine(sender, waitedMs, msgId) });
  let lastBlockAnswerId = 0; // HAND-RAISE-SEMANTICS ② — the last ledger answer that resumed this seat (one answer resumes once)
  let handLadder: { at: number; ladder: import('../msg/hand-raise-ladder.js').FederationLadder; humanLead?: import('../msg/hand-raise-ladder.js').HumanLeadPort } | null = null;
  const refreshHqGates = async (op: 'sweep' | 'check-gates'): Promise<boolean> => {
    if (!remoteMail) return false;
    const project = ({ msgId, sender, correlationId }: import('./hand-raise-reply-gate.js').HandRaiseQuery) => ({ msgId, sender, correlationId });
    const hands = handRaiseGate.open().map(project);
    const questions = questionGate.open().map(project);
    if (op === 'check-gates' && hands.length === 0 && questions.length === 0) return false;
    try {
      hqGateFacts = await remoteMail.rest({ op, hands, questions }) as MailSweepResult;
      return true;
    } catch (error) { hqGateFacts = null; hqRestError(error); return false; }
  };
  let hqSweepRunning = false;
  const parkKey: Key = { ...seatStopKey };
  let parkAfter = Infinity, cpuTarget = Infinity, checkingPark = false;
  let sampled = Date.now(), usage = process.cpuUsage();
  const quietHand = () => !busy && !tuiClosed && !!id && !queue.count && !finishFirst.heldCount() &&
    !backgroundRunning() && !deadWait.running() && !activeShellCapsules.size && !turnAutoRetry &&
    !autopilot?.isActive() && isInternalWakeForeground() && !input.editor.text && !interviewDraftText() &&
    !restoreDraft && !editingQueuedItem && !tuiPendingKeyCount() && !replay.length &&
    Date.now() - Math.max(handQuietSince, tuiLastHumanKeyAt()) > parkAfter;
  const checkPark = async () => {
    if (!hand || !idle || checkingPark) return;
    checkingPark = true;
    try {
      ({ ms: parkAfter, cpu: cpuTarget } = idle.handIdlePolicy());
      const now = Date.now(), current = process.cpuUsage();
      const cpu = (current.user + current.system - usage.user - usage.system) / ((now - sampled) * 10);
      if (!busy && handQuietSince <= sampled && cpu >= cpuTarget)
        debug.log('seat.drive', 'idle-high-cpu', { hand, cpu, cpuTarget, elapsedMs: now - sampled });
      sampled = now; usage = current;
      await idle.parkIdleHand({ quiet: quietHand, ms: parkAfter, now: Date.now, status: idle.paneStatus,
        leaseFree: async () => remoteMail ? (await remoteMail.rest({ op: 'park-check' })) === true
          : !process.env.ELANOUS_HQ_ELN && idle.leaseQuiet(hand, effectiveInstanceRoot()),
        save: () => injectKey(parkKey),
      });
    } catch (error) { debug.log('seat.drive', 'park-refused', { hand, error: String(error) }); }
    finally { checkingPark = false; }
  };
  const handRaiseTick = setInterval(() => {
    void checkPark();
    if (remoteMail) {
      if (hqSweepRunning) return;
      hqSweepRunning = true;
      void refreshHqGates('sweep').then((ok) => {
        if (ok) { handRaiseGate.tick(); questionGate.tick(); }
        return sendResetDone();
      }).catch(hqRestError).finally(() => { hqSweepRunning = false; });
      return;
    }
    try { handRaiseGate.tick(); } catch { /* fail-open: the gate logs its own failures */ }
    try { questionGate.tick(); } catch { /* fail-open: the gate logs its own failures */ }
    // OP-DIGEST-FLUSH-TICK — the OP machine digest flushes on this minute tick too (it used to flush only inside a write
    // to OP, so a quiet OP inbox kept decision items parked past the 30-min window). Idempotent under an immediate txn.
    try { withLedger((store) => store.flushOpDigestIfDue()); } catch (error) { debug.log('msg.op-digest', 'tick-flush-failed', { error: String(error).slice(0, 200) }); }
    try {
      const { resolveSeatId } = require('./seat-mail-boot.js') as typeof import('./seat-mail-boot.js');
      const seat = resolveSeatId(process.cwd());
      if (!seat) return;
      // COORD-QUESTION-LANE — on the HQ seat only: a coordinator question unanswered past sla_min → one «OP 가 아직 못 봄» reply
      // to its asker (graphs/policies/coord-question-lane.yaml · never COS · not an incident).
      try {
        const lane = require('./coord-question-lane.js') as typeof import('./coord-question-lane.js');
        const lanePolicy = lane.readCoordQuestionPolicy();
        if (lanePolicy && lanePolicy.hq === seat.trim().toUpperCase()) withLedger((store) => lane.sweepCoordQuestionSla(store, seat, Date.now(), { policy: lanePolicy, log: (event, data) => { debug.log('tui', event, data); } }));
      } catch (error) { debug.log('tui', 'coord-question.sla-failed', { error: String(error).slice(0, 200) }); }
      const ladderModule = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
      const now = Date.now();
      // The federation map changes rarely: re-read it at most every 5 minutes.
      if (!handLadder || now - handLadder.at > 5 * 60_000) {
        // SPACE-LEAD-HUMAN — spaces a person leads (federation.humanLead · default off → undefined, the sweep is unchanged).
        let humanLead: import('../msg/hand-raise-ladder.js').HumanLeadPort | undefined;
        try { humanLead = (require('../seat/space-lead-live.js') as typeof import('../seat/space-lead-live.js')).liveHumanLeadPort(); } catch { humanLead = undefined; }
        handLadder = { at: now, ladder: ladderModule.loadFederationLadder(), ...(humanLead ? { humanLead } : {}) };
      }
      const ladder = handLadder.ladder;
      const humanLead = handLadder.humanLead;
      // UPWARD-MAIL ③ — a sub-coordinator's held ✋ climbs to graphs/policies/upward-mail.yaml after_sub_coordinator (COS), not the HQ.
      const sweepLadder = (require('../kit/mail-route/upward-mail.js') as typeof import('../kit/mail-route/upward-mail.js')).upwardHandLadder(ladder);
      withLedger((store) => ladderModule.sweepHandRaises(store, { ladder: sweepLadder, now: () => now, involving: seat, ...(humanLead ? { humanLead } : {}),
        raiseDecision: ladderModule.spawnHandDecision, log: (event, data) => { debug.log('needhuman', event, data); } }));
      // HAND-ROUTE-GUARDIAN-MISROUTE — ✋ at a loop-agent address (GUARDIAN · no ✋ responder) past hand-routes.yaml
      // loopHands.slaMinutes go to the hand's coordinator from here too: the steward graph was the only carrier and died at R1
      // for 14 ticks on 11-28. Ledger-idempotent (exactly once per ✋) — this seat's ✋ only (sent · held · would take).
      try {
        const { sweepLoopHandSla } = require('../kit/mail-route/dormant-watch.js') as typeof import('../kit/mail-route/dormant-watch.js');
        withLedger((store) => sweepLoopHandSla(store, { nowMs: now, hq: ladder.hq, parentOf: ladder.parentOf, involving: seat, log: (event, data) => { debug.log('msg', event, data); } }));
      } catch (error) { debug.log('msg', 'msg.loop-hand-sla', { phase: 'tui-sweep-failed', error: String(error).slice(0, 200) }); }
      // HAND-RAISE-SEMANTICS ② (CEO 11-30 16:3x) — a latched block whose ✋ the ledger shows answered (resolved · rejected · replied
      // on any row of its chain) resumes the seat here and the answer goes in through the seat-mail door. HAND-02 11-30: RESOLVED by
      // TC · COS, the seat still «⏸ Blocked» — the in-memory reply match was the only door back. One answer resumes once.
      try {
        const latch = agentEvents.latched();
        if (latch) {
          const br = require('./blocked-resume.js') as typeof import('./blocked-resume.js');
          const answer = withLedger((store) => br.answerToBlockedSeat(store, { seat, mailIds: needsHuman.activeMailIds(), sinceMs: latch.at, notBeforeId: lastBlockAnswerId }));
          if (answer) {
            lastBlockAnswerId = answer.answerId;
            needsHuman.resumed(); agentEvents.resume(); goalContinue?.noteHumanTurn(); clearBlockedNotices();
            const line = br.blockAnswerLine(answer);
            queue.enqueueNotice(line, 'seat-mail', { urgent: true, mailClass: 'P0', mailIntent: 'decision' });
            pushNotice(line);
            if (!busy) idleWakeDoor.knock('seat-mail');
            debug.log('needhuman', 'needhuman.resumed-by-ledger', { seat, handId: answer.handId, answerId: answer.answerId, by: answer.by, closedBy: answer.closedBy, reason: latch.reason, detail: latch.detail ?? null, blockedMs: Date.now() - latch.at });
            render();
          }
        }
      } catch (error) { debug.log('needhuman', 'needhuman.resume-check-failed', { error: String(error).slice(0, 200) }); }
      // MSG-WAIT-CONTRACT ③ — reply waits this seat asked or is asked (msg ask · MsgAsk): reminder at 10m, cancel at 15m.
      const waitContract = require('../msg/msg-wait-contract.js') as typeof import('../msg/msg-wait-contract.js');
      withLedger((store) => waitContract.sweepWaitContracts(store, { now, involving: seat, parentOf: ladder.parentOf }));
    } catch (error) { debug.log('needhuman', 'needhuman.sweep-failed', { error: String(error).slice(0, 200) }); }
  }, HAND_RAISE_TICK_MS);
  (handRaiseTick as { unref?: () => void }).unref?.();
  // BUS-SEAT-TURN ② — OP context bus items addressed to this seat knock the seat-mail door (coalesced · src/tui/bus-wake.ts).
  let busWakeApplied: ((ids: readonly string[]) => void) | undefined;
  try {
    const busSeat = detectSeat(process.cwd())?.seat ?? null;
    if (busSeat) {
      // KIT mail-route fold-once — the TUI bundle and the repl mid-turn path list a mail id once per seat (11-27 «다이제스트 경로 둘»).
      const foldKit = require('../kit/mail-route/fold-once.js') as typeof import('../kit/mail-route/fold-once.js');
      foldKit.activateMailFold(foldKit.createMailFoldLedger(busSeat, { file: foldKit.mailFoldFile(busSeat) }));
      const { watchBus } = require('../op-context-bus/bus.js') as typeof import('../op-context-bus/bus.js');
      const { wireBusWake } = require('./bus-wake.js') as typeof import('./bus-wake.js');
      const busRoot = (require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js')).elanousStateRoot();
      // CONTEXT-BUS-FEDERATION — every space the seat reads (own · HQ · OP); the gate still wakes only on items addressed to it.
      const busSpaces = (require('../op-context-bus/spaces.js') as typeof import('../op-context-bus/spaces.js')).liveBusSpacesForSeat(busSeat);
      const busWake = wireBusWake({ seat: busSeat,
        steerP0: (item) => {
          if (!busy || !steerRequest.current) return false;
          return steerRequest.current(`bus-p0:${item.id}`, `P0 bus item ${item.id} (${item.from}): ${item.body}`, false);
        },
        // REMOTE-SEAT-MAIL-HQ — a remote seat's bus is HQ's: its items ride the HQ mail stream (`bus` frames).
        subscribe: (onItems) => {
          if (remoteMail) return remoteMail.client.onBus((items) => onItems(items as Parameters<typeof onItems>[0]));
          const stops = busSpaces.map((s) => watchBus(busRoot, onItems, { space: s.space })); return () => { for (const stop of stops) stop(); };
        },
        wake: (text, urgent) => {
          queue.enqueueNotice(text, 'seat-mail', { occurredAt: Date.now(), ...(urgent ? { urgent: true, mailClass: 'P0' as const } : {}) });
          if (!busy) idleWakeDoor.knock('seat-mail');
          render();
        } });
      busWakeApplied = (ids) => busWake.applied(ids);
      const prevFlip = onBusyFlip;
      onBusyFlip = () => { prevFlip?.(); if (!busy) busWake.delivered(); };
    }
  } catch (error) { debug.log('bus', 'bus.wake-wire-failed', { error: String(error).slice(0, 200) }); }
  // A ✋ is held from its ARRIVAL (a turn blocked in a wait never reaches its end — 11-25 TC).
  const noteHandArrivals = (arrivals?: readonly import('./seat-mail-arrival.js').SeatMailArrivalInfo[]): void => {
    for (const a of arrivals ?? []) {
      if (!a.sender || typeof a.msgId !== 'number' || !isHandRaiseMail(a)) continue;
      const arrivedAt = a.createdAt ? Date.parse(a.createdAt) : NaN;
      const reason = a.refs?.find((r) => r.startsWith('reason:'))?.slice('reason:'.length);
      handRaiseGate.noteUnanswered({ msgId: a.msgId, seat: a.seat, sender: a.sender, ...(reason ? { reason } : {}), ...(Number.isFinite(arrivedAt) ? { arrivedAt } : {}) });
    }
    // MSG-WAIT-CONTRACT ④ — a question/decision is held from its arrival too (closed by any post back to its sender).
    const waitContract = require('../msg/msg-wait-contract.js') as typeof import('../msg/msg-wait-contract.js');
    for (const a of arrivals ?? []) {
      if (!a.sender || typeof a.msgId !== 'number' || a.sender === a.seat || !waitContract.isAnswerExpectedMail(a)) continue;
      const arrivedAt = a.createdAt ? Date.parse(a.createdAt) : NaN;
      questionGate.noteUnanswered({ msgId: a.msgId, seat: a.seat, sender: a.sender, ...(Number.isFinite(arrivedAt) ? { arrivedAt } : {}) });
    }
  };
  // MAIL-TRIAGE-TASKQUEUE — arrivals become keyed tasks; a duplicate / status delta merged into an open task costs no turn.
  // Runs after the ✋ / question gates and autopilot saw every arrival (class A = HandRaise · those gates own its closing).
  const mailTriage = createMailTriageWire({ removeQueuedNotice, ledgerOptions: { log: (event, data) => { debug.log(event, event === 'mail.triage' ? 'triage' : event.slice('mail.'.length), data); } } });
  // SEAT-MAIL-PASSIVE-DEFAULT — a request from above on the federation ladder is a work order (turn); from a peer or a
  // subordinate it rides the 10-min digest. The ladder is the same 5-min cache the ✋ sweep reads; unreadable → unknown (turn).
  const senderAboveOf = (sender: string, recipient: string): boolean | undefined => {
    try {
      const now = Date.now();
      if (!handLadder || now - handLadder.at > 5 * 60_000) {
        const ladderModule = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
        handLadder = { at: now, ladder: ladderModule.loadFederationLadder() };
      }
      return senderAboveOnLadder(handLadder.ladder, sender, recipient);
    } catch { return undefined; }
  };
  // SEAT-TURN-FOLLOWUPS ② — delegation facts for the router: a reply to our own mail, or a result for a cell this seat
  // assigned (a `cell:` ref on mail this seat sent in the last 14 days) wakes the delegator. Ledger read · fail-open.
  const delegation = {
    replyToOwn: (replyTo: number, seat: string): boolean => withLedger((store) => ledgerDelegationFacts(store.db).replyToOwn(replyTo, seat)),
    cellDelegated: (cells: readonly string[], seat: string): boolean => withLedger((store) => ledgerDelegationFacts(store.db).cellDelegated(cells, seat)),
  };
  // SEAT-TURN-FOLLOWUPS — a retraction (`supersedes`) blocks outward actions on the retracted mail's cell/PR refs.
  const noteRetractions = (arrivals?: readonly { supersedes?: number }[]): void => {
    for (const arrival of arrivals ?? []) {
      const retractedId = arrival.supersedes;
      if (typeof retractedId !== 'number' || retractedId <= 0) continue;
      try {
        const refs = withLedger((store) => {
          const row = store.db.query('SELECT refs_json FROM msg_messages WHERE id = ?').get(retractedId) as { refs_json?: string | null } | null;
          return row?.refs_json ? (JSON.parse(row.refs_json) as string[]) : [];
        });
        const targets = (require('../llm/seat-action-stationarity.js') as typeof import('../llm/seat-action-stationarity.js')).noteRetractedRefs(refs);
        if (targets.length) debug.log('tui.next', 'retracted-targets', { retracts: retractedId, targets });
      } catch { /* old ledger (no refs_json) or unreadable: nothing to block */ }
    }
  };
  // SEAT-MAIL-FLOOD (Q9) meter — one per seat TUI; the diverted feed hands it G's folds too (RAIL30 ②).
  const seatFloodMeter = (() => { const seat = detectSeat(process.cwd())?.seat; return seat ? createFloodMeter(seat, (event, data) => { debug.log('msg.flood', event, data); }) : null; })();
  let seatMailBusBridge: SeatMailBusBridge | null = null; // INBOX-1E-A — wired below once the turn-event bus exists
  const seatMailWatcher = createSeatMailArrivalWatcher(process.cwd(), queue, {
    // INBOX-1D — the mail watcher's queue rows join the bus lane's judge: one mail = one surface.
    dedupe: noticeDedupe,
    senderAbove: senderAboveOf,
    delegation,
    ...(remoteMail ? {} : { heartbeat: { getSessionId: () => id } }),
    handRaise: { replied: handClosed, noteUnanswered: (q) => handRaiseGate.noteUnanswered(q) },
    leaderHandCard: (seat) => {
      if (remoteMail) return remoteMail.client.read(0).leaderHandCard ?? null;
      const ladderModule = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
      const { seatMemoryDir } = require('../seat-memory/seat-memory.js') as typeof import('../seat-memory/seat-memory.js');
      const opens = withLedger((store) => ladderModule.openHands(store, { now: Date.now(), involving: seat }));
      return ladderModule.leaderHandCard({ seat, opens, memories: ladderModule.readLeaderHandMemories(seatMemoryDir(seat)) });
    },
    onArrived: ((inner) => (arrivals?: Parameters<typeof inner>[0]) => { noteRetractions(arrivals); needsHuman.noteArrivals(arrivals); try { noteHandArrivals(arrivals); } catch { /* fail-open */ } noteAutopilotMail(arrivals);
      const kept = mailTriage.filterArrivals(arrivals);
      if (arrivals !== undefined && arrivals.length > 0 && kept !== undefined && kept.length === 0) return; // all absorbed: no knock
      // INBOX-1E-A — kept arrivals ride the turn-event bus (dedupeKey mail:<msgId>); the queue's deliveryOrder stays the only ordering path.
      if (!busy) for (const arrival of kept ?? []) if (arrival.msgId !== undefined) seatMailBusBridge?.arrive({ msgId: arrival.msgId, text: arrival.text, urgent: (arrival as { urgent?: boolean }).urgent === true });
      inner(kept); })(seatMailOnArrived({
      busy: () => busy, injectKey: () => { idleWakeDoor.knock('seat-mail'); }, queueWake,
      ...(coordinator ? { coordinator: { seat: coordinator, wake: queue.wakeCoordinatorMail, log: emitTurnLife } } : {}),
      // SEAT-MAIL-FLOOD (Q9) — seats only: > 10 turn-opening mails in 10 min → only crown · human · ✋ · alert · P0 open a turn.
      ...(seatFloodMeter ? { flood: seatFloodMeter } : {}),
      // SEAT-MAIL-COALESCE-NOTICE — arrivals within 3s share one knock (one digest turn).
      schedule: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
      enqueueMidTurn: (event, onDrained) => {
        const offerSteer = (urgentOverride?: boolean): boolean => {
          if (event.kind !== 'seat-mail' || !steerRequest.current) return false;
          // SEAT-STEER-PREEMPT ② (OP #132479 ②): 결정 우편(구조화 intent)은 urgent steer 로 제안돼 실행 중
          // 턴을 선점한다. 보안 계약(b5c5c3b3) 보존 — 보낸 자리 이름은 무시되고 결정은 intent 만으로 인식된다.
          const steerId = offerSeatMailSteer(event, (id, text, urgent, seatMail) => steerRequest.current?.(id, text, urgent, seatMail) === true, () => ++steerSerial, urgentOverride);
          if (steerId === null) return false;
          mailSteers.set(steerId, Number(event.id));
          debug.log('tui.next', 'seat-mail-steer-offered', { msgId: Number(event.id), steerId });
          return true;
        };
        // QUEUE-FINISH-FIRST ⊕ QUEUE-P1-3MIN — while the seat's own work is open: P2 is held (the next continuation peeks
        // it); a P1 joins the running turn at the next step boundary (steer · after the running tool batch, never cutting
        // a tool) once it has waited 60 s — a decision at once. P0 and related mail keep the steer path unchanged.
        // DIR-PERSON-TURN-NO-ALERT-PREEMPT — a person's own turn is not cut by machine mail (COS «미회신» alert bursts): it
        // stays queued and starts at that turn's end (a P0 passes the idle boundary at once). Crown · person · proxy ·
        // release-stop still steer in (queue-finish-first.ts preemptsPersonTurn).
        if (event.kind === 'seat-mail') {
          const gate = personTurnMailGate(finishFirst, queue.logicalItems, Number(event.id), Date.now());
          if (gate.kind === 'held') {
            debug.log('tui.queue', 'held', { class: gate.cls, waitedMs: 0, reason: 'person-turn', msgId: Number(event.id), midTurn: true,
              ...(gate.item.firstClass ? { firstClass: gate.item.firstClass } : {}), ...(gate.item.mailIntent ? { intent: gate.item.mailIntent } : {}) });
            return false;
          }
          if (gate.kind === 'steer' && offerSteer()) {
            debug.log('tui.queue', 'person-turn-steer', { class: gate.cls, msgId: Number(event.id) });
            return true;
          }
        }
        if (event.kind === 'seat-mail' && finishFirst.holding()) {
          const msgId = Number(event.id);
          const item = queue.logicalItems.find((one) => one.kind === 'notice' && one.source === 'seat-mail' && one.msgId === msgId);
          const cls = item ? finishFirst.classify(item) : null;
          if (item && cls) {
            const action = midTurnMailAction(item, cls, true, Date.now());
            if (action.kind === 'held') {
              debug.log('tui.queue', 'held', { class: cls, waitedMs: 0, reason: 'work-in-progress', msgId, midTurn: true });
              return false;
            }
            if (action.kind === 'steer-at') {
              debug.log('tui.queue', 'held', { class: cls, waitedMs: 0, reason: 'p1-gate', msgId, midTurn: true, joinInMs: action.inMs });
              const timer = setTimeout(() => {
                const still = queue.logicalItems.find((one) => one.id === item.id && one.status === 'queued');
                if (!still) return;
                if (busy && offerSteer()) { finishFirst.noteP1Steered(still); return; }
                injectKey(queueWake);
              }, action.inMs);
              (timer as { unref?: () => void }).unref?.();
              return false;
            }
            if (cls === 'P1' && offerSteer()) { finishFirst.noteP1Steered(item); return true; }
            // OP-FIRST-CLASS-DECISION-LANE (대표 12-02) — a first-class decision joins the running turn at its next request boundary
            // as a plain steer: never the urgent cut of the in-flight request (the running turn is not stopped).
            if (item.firstClass !== undefined && offerSteer(false)) {
              debug.log('tui.queue', 'first-class', { reason: item.firstClass, boundary: 'step', msgId });
              return true;
            }
          }
        }
        if (offerSteer()) return true;
        const sid = telemetrySessionId; return sid !== null && enqueueMidTurnEvent(sid, event, onDrained);
      },
      removeQueuedNotice,
    })),
    turnLifeLog: emitTurnLife,
    // REMOTE-SEAT-MAIL-HQ — the HQ inbox (last stream frame · in memory) and HQ receipts; HQ's bell is the doorbell (a new frame
    // rings it). The dispatch boundary fetches HQ per-id ACK and reset facts before it drains the queue.
    ...(remoteMail ? {
      messages: { read: (_cwd: string, afterId: number) => remoteMail.client.read(afterId), receipts: remoteMail.client.receipts,
        ackedIds: () => new Set(hqQueueFacts?.ackedIds),
        queueReset: {
          read: () => hqQueueFacts?.reset ?? null,
          done: (_seat, counts) => {
            const signal = hqQueueFacts?.reset;
            if (!signal || pendingReset?.at === signal.at) return;
            pendingReset = { at: signal.at, counts };
            void sendResetDone();
          },
        },
      },
      bell: { dir: joinPath(effectiveInstanceRoot(), 'remote-hand', 'hq-mail-bell'), seat: remoteMail.seat,
        watch: (_dir: string, onEvent: (file: string | null) => void, _onError: (error: unknown) => void, files: readonly string[]) => {
          const off = remoteMail.client.onInbox(() => onEvent(files[0] ?? null));
          return { close: off };
        } },
    } : {
    messages: { read: (cwd, afterId) => readSeatMailMessages(cwd, afterId), receipts: createLedgerReceiptWriter(),
      // SEAT-QUEUE-PRIORITY-LANES ⑤ — a mail acked by id (msg clear · fold card) leaves the TUI queue at the next boundary.
      ackedIds: (seat, ids) => readAckedSeatMailIds(seat, ids),
      // SEAT-QUEUE-RESET ③ — `eln seat queue reset <seat>` from outside: applied at this TUI's next turn boundary.
      queueReset: {
        read: (seat) => readQueueResetSignal(effectiveInstanceRoot(), seat),
        done: (seat, counts) => { const signal = readQueueResetSignal(effectiveInstanceRoot(), seat); if (signal) writeQueueResetDone(effectiveInstanceRoot(), signal, { appliedAt: new Date().toISOString(), ...counts }); },
      } },
    }),
    ...(seatMailAdapter ? { mailAdapter: seatMailAdapter } : {}),
    wakeFilter: seatMailWakeFilter,
  });
  // Project the actual watcher's health alongside the existing plan in every header render.
  const mailHeaderSeat = options.seatPlanBootForTest;
  seatMailHeader = createSeatMailHeaderHook(
    mailHeaderSeat?.cwd ?? process.cwd(),
    mailHeaderSeat ? { home: mailHeaderSeat.home } : {},
    seatPlan,
    seatMailWatcher,
    remoteMail ? { seat: remoteMail.seat, unread: () => remoteMail.client.status().unread, banner: () => remoteMail.client.bannerLine() } : null,
  );
  try { seatMailWatcher.start(); } catch { /* the header exposes start-error without aborting the TUI */ }
  // SEAT-WORK-PULL (OP #139787 · part 4 mount) — an idle seat with no in-flight work pulls the
  // next roster cell on a periodic poll: claimed → one 'work-pull' notice + one queueWake inject
  // through the same idle door as seat mail; no-work → evidence line only (no notice, no turn).
  // The person-first gate is the boot-race rule: before the seat's own first turn, even the poll
  // stays silent. A non-seat TUI mounts nothing (detectSeat null → no polling at all).
  let workPullStop: (() => void) | null = null;
  if (options.workPullForTest !== null) {
    const workPullSeat = options.workPullForTest?.seat !== undefined
      ? options.workPullForTest.seat
      : (detectSeat(process.cwd())?.seat ?? null);
    // SUBAGENT-WIP-INVISIBLE — a seat's Agent spawns are registry rows stamped with this seat (parentSeat), so the census
    // and both pull doors read «waiting on N subagents» as working, and a restarted seat can list its children's task ids.
    if (workPullSeat && options.workPullForTest === undefined && !getActiveAgentWorkerBridge()) {
      try {
        const { AgentWorkerBridge, setActiveAgentWorkerBridge } = await import('../nexus/worker-registry/agent-worker.js');
        const { WorkerRegistryStore } = await import('../nexus/worker-registry/store.js');
        const { nexusRootDir } = await import('../nexus/paths.js');
        const { join } = await import('node:path');
        setActiveAgentWorkerBridge(new AgentWorkerBridge({ store: new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite')), seat: workPullSeat }));
      } catch { /* no registry = the pre-fix reading (children unseen), the TUI still runs */ }
    }
    // SUBAGENT-SCALE-OUT — past the local fan-out ceiling a background Agent launch runs as a child harness on a worker host
    // the census names (none named = the old local queue). Numbers: graphs/policies/subagent-scale-out.yaml `overflow:`.
    if (options.workPullForTest === undefined) {
      try {
        const { activeSubagentOverflow, bindSubagentOverflow, createLiveSubagentOverflow, watchSubagentKpi } = await import('../worker/subagent-overflow.js');
        const { loadSubagentScaleOutPolicy } = await import('../worker/subagent-scale-out.js');
        if (!activeSubagentOverflow()) {
          const o = loadSubagentScaleOutPolicy().overflow;
          bindSubagentOverflow(createLiveSubagentOverflow({ timeoutMs: o.remoteTimeoutMin * 60_000 }));
        }
        await watchSubagentKpi();
      } catch { /* a malformed policy = no overflow; launches queue locally as before */ }
    }
    try {
      const { mountSeatWorkPull } = await import('./seat-work-pull.js');
      workPullStop = mountSeatWorkPull({
        seat: workPullSeat,
        busy: () => busy,
        personTurnStarted: () => personTurnStarted,
        gate: seatPullGate,
        enqueueNotice: (text) => queue.enqueueNotice(text, 'work-pull', {}),
        injectKey: (key) => { injectKey(key as Key); }, queueWake,
        ...(options.workPullForTest?.pullDeps ? { pullDeps: options.workPullForTest.pullDeps } : {}),
        ...(options.workPullForTest?.intervalMs !== undefined ? { intervalMs: options.workPullForTest.intervalMs } : {}),
      });
    } catch { /* the pull is optional; the doors and mail still work */ }
  }
  // ELN-EXTERNAL-EVENTS-BETWEEN-TURNS — a harness child finishing, or a graph
  // node ending, stays a queued notice. The idle door opens only when nothing
  // is running; a running turn is never steered.
  const idleEventWake = createIdleEventWake({
    busy: () => busy,
    injectKey: () => { /* the single door knocks; this leaf only queues */ },
    queueWake,
    enqueueChild: (info) => childNotices.harnessChildFinished(info),
    enqueueGraphNode: (text) => childNotices.graphNodeStalled(text),
    enqueueGraphRun: (text) => childNotices.graphNodeStalled(text),
    childLabel: idleChildLabel,
    graphNodeText: graphNodeEndNotice,
    graphRunText: graphRunIdleNotice,
  });
  const { globalTaskNotificationQueue } = await import('../agent/task-notification.js');
  const offIdleChildWake = globalTaskNotificationQueue.onEnqueue((n) => {
    if (idleEventWake.onChild(n)) idleWakeDoor.knock('graph-node');
  });
  const { onGraphNodeLifecycle, onGraphRunIdleWake } = await import('../graph-runner/runner.js');
  const { graphProgressObservation } = await import('../graph-runner/graph-progress-observation.js');
  // A node end only queues. The knock is the run-level wake below (once).
  const offIdleGraphNode = onGraphNodeLifecycle((event) => {
    const observed = graphProgressObservation(event);
    if (observed) idleEventWake.onGraphNode(observed);
  });
  const offIdleGraphWake = onGraphRunIdleWake((wake) => {
    if (idleEventWake.onGraphRun(wake)) idleWakeDoor.knock('graph-node');
  });
  // ELS-GRAPH-LIVE-VIEW — inside an els pane (els sets ELANOUS_ELS_WS), this process's graph runs become a child tab in
  // that workspace: node chain in start order, node-progress as each line's note, ● ◐ ✕ from the last event.
  const elsGraphWs = process.env.ELANOUS_ELS_WS?.trim();
  let offElsGraph: () => void = () => {};
  if (elsGraphWs) {
    const [{ wireElsGraphProducer }, { requestEls }, { elsSocketPath }, { onGraphNodeProgress }] = await Promise.all([
      import('../els/graph-producer.js'), import('../els/client.js'), import('../els/server.js'), import('../graph-runner/runner.js')]);
    const producer = wireElsGraphProducer({ ws: elsGraphWs, socketPath: process.env.ELANOUS_ELS_SOCKET?.trim() || elsSocketPath(),
      cwd: process.cwd(), request: (socketPath, request) => requestEls(socketPath, request),
      sources: { onLifecycle: onGraphNodeLifecycle, onProgress: onGraphNodeProgress, onRunEnd: onGraphRunIdleWake } });
    offElsGraph = () => producer.dispose();
  }
  // AGENT-AS-WORKER: ensure production TUI spawns register in worker-registry.sqlite and emit child events to els.
  const [{ globalAgentRegistry }, { ensureDefaultAgentWorkerBridge }, { wireAgentChildEvents }] = await Promise.all([
    import('../agent/registry.js'), import('../nexus/worker-registry/agent-worker.js'), import('../agent-events/emit.js')]);
  try { ensureDefaultAgentWorkerBridge(); } catch { /* fail-open */ }
  const childEvents = wireAgentChildEvents({ registry: globalAgentRegistry, cwd: process.cwd() });
  const prevOffElsGraph = offElsGraph;
  offElsGraph = () => { prevOffElsGraph(); childEvents.dispose(); };
  // OP-EVENT-WATCH-WAKE: 감시 줄이 큐에 들어가면 queueWake. spawn·줄 버퍼는 runner.
  const eventWatchWake: { current: (() => void) | null } = { current: null };
  // Read through a local so a literal-empty test env does not narrow the command to "".
  const eventWatchEnv = process.env.ELANOUS_EVENT_WATCH;
  const eventWatchCommand = (eventWatchEnv ?? '').trim();
  // ELANOUS_EVENT_WATCH_DEADLINE_MS is a duration. 600000 means ten minutes from now,
  // not an absolute epoch (that comparison expires the watch on the first tick).
  const { eventWatchDeadlineMs } = await import('./event-watch-deadline.js');
  const eventWatchDeadline = eventWatchDeadlineMs(process.env.ELANOUS_EVENT_WATCH_DEADLINE_MS, Date.now());
  const eventWatchStop: { current: (() => void) | null } = { current: null };
  /** Dequeued interruption belongs to the next actual chat turn, even if a notice yields the door. */
  let interruptContextFor: NextTuiQueueInterruptReason | null = null;
  /** mf1(#38102 r4): the notice dispatchQueued is about to open — consumed (and cleared) by startChatTurn. */
  let pendingNoticeTurn: {
    id: string;
    source: string;
    text: string;
    /** Poll time. The leaf records this as receivedAt, separate from injectedAt. */
    receivedAt: number;
    occurredAt?: number;
    /** The leaf's turn-end step. Entry does not import the receipt. */
    finish: (turnOk: boolean) => Promise<unknown>;
  } | null = null;
  /** ELN-QUEUE-SUPERSEDE — the queued text leaving now and the «대체 후보» model-context line its turn carries. */
  let replacementContextFor: { text: string; line: string } | null = null;
  /** The prompt text a queued submission displaced; it comes back once that submission is sent. */
  let restoreDraft: string | null = null;
  /** ⏰/↻ lines from the wakeup scheduler and the internal-turn door (newest last, at most three). */
  let notices: string[] = [];
  let internalNotices: string[] = [];
  eventWatchWake.current = () => { idleWakeDoor.knock('external-event'); };
  if (eventWatchCommand.length > 0) {
    void import('./event-watch-runner.js').then(({ startEventWatchRunner, attachEventWatchProcess }) => {
      const runner = startEventWatchRunner(queue, {
        command: eventWatchCommand,
        deadlineMs: eventWatchDeadline,
        onQueued: () => { eventWatchWake.current?.(); },
      });
      const attached = attachEventWatchProcess(runner, eventWatchCommand, { deadlineMs: eventWatchDeadline });
      eventWatchStop.current = () => { attached.stop(); };
    });
  }
  const internalWake: Key = { name: '', ctrl: false, shift: false, raw: '' };
  let wakeup: NextTuiWakeup | null = null;
  /** Binds the wakeup file to the current conversation; call after every `id` change (same id is ignored). */
  let bindWakeupSession: ((sessionId: string | null) => void) | null = null;
  let loopBranch: NextTuiLoopBranch | null = null;
  let decideBranchRoute: ((input: string) => string) | undefined;
  let pluginWizardFlow: ReturnType<typeof import('./branches/plugin-wizard.js').createPluginWizardFlow> | null = null;
  // TURN-END-BEFORE-GOAL — 답이 약속만 하고 끝나면 깨움 문으로 한 턴 더(classic 과 같은 모듈 · 동적 로드).
  let goalContinue: ReturnType<(typeof dashboardRuntime)['createGoalContinue']> | null = null;
  /** RESOURCE-OPT-HOURLY (L1): the HQ coordinator's hourly assignment-turn gate (OP seat only). */
  let resourceOptGate: AssignmentGate | null = null;
  /** SESSION-AUTOPILOT — the session's autopilot controller (state file in the memory store · created with the wake door). */
  let autopilot: import('../session-autopilot/autopilot.js').SessionAutopilot | null = null;
  /** The chip on the status line («🚗 AUTO · <goal> · next ⏰hh:mm») — refreshed on boot, turn end, tick and /autopilot. */
  let autopilotChip = '';
  /** AUTOPILOT-TASK-GOAL-PIN — task-goal pins drawn just above the input («📌 i/n …» · one «⌛ 핀 만료» line) · never the chip. */
  let autopilotPins: string[] = [];
  /** Recompute the pin block (task pins · their agents · background agents); true when it changed. */
  const composePinBlock = (): boolean => {
    let next: string[] = [];
    try { next = pinnedAgents.compose(autopilot ? autopilot.pinEntries() : [], Date.now(), (capsuleId) => queue.capsuleConsumed(capsuleId),
      (capsuleId) => backgroundJobs.snapshot()?.tasks?.find((task) => task.id === capsuleId)?.corrections); }
    catch (error) { debug.log('autopilot', 'pin-block-failed', { error: String(error).slice(0, 200) }); }
    const changed = next.join('\n') !== autopilotPins.join('\n');
    if (changed) autopilotPins = next;
    return changed;
  };
  /** A seat retro/bulletin rhythm already wakes this session (coordinators add no extra timer). */
  let autopilotRhythm = false;
  /** SEAT-PULL-ON-IDLE-LIVE — 골이 다음 턴을 안 열었을 때만, opt-in 자리의 빈 계획에서 칸 하나를 집는다. */
  let seatSelfPull: SeatPullAfterGoalDeps['hook'] = null;
  /** 이번 턴이 실패·취소로 끝났나 — 그런 턴은 이어가지 않는다. */
  /** 마지막으로 관측에 남긴 접힌 중간 답 수(next · 바뀔 때만 'folded' 한 줄). */
  let interimFoldedShown = 0;
  // TUI-NOTICE-QUIET: only act-on-it or failure notices reach the screen; the rest is logged (chat/notice-gate.ts).
  const noticeGate = createNoticeGate((kind, line) => {
    debug.log('tui.notice', 'suppressed', { kind, text: line.slice(0, 200) });
  });
  const pushNotice = (line: string): void => {
    notices = nextNoticeRows(notices, { kind: 'notice', line: safeStatusText(line) }, noticeGate);
  };
  // SEAT-TUI-SINGLETON-PASSIVE — passive banner on the first frame; the owner keeps its lease beating (lost → reboot passive).
  if (seatDrive.banner) pushNotice(seatDrive.banner);
  const passiveTimeoutKey: Key = { ...seatStopKey };
  const passiveIdle = seatDrive.passive ? passiveTimer(() => injectKey(passiveTimeoutKey)) : undefined;
  const seatDriveBeat = (await import('./seat-drive-wire.js')).startOwnerBeat(seatDrive, {
    log: (event, data) => { debug.log('seat.drive', event, data); },
    notice: (line) => { pushNotice(line); try { render(); } catch { /* first frame not painted yet */ } },
    restart: () => { if (id) { requestTuiSelfRestartNow(`seat-stop:migrate:${id}`, Date.now()); } injectKey(seatStopKey); },
    quit: () => { injectKey(seatStopKey); },
  });
  clearBlockedNotices = (causeKey?: string, bannerLine?: string): boolean => {
    const next = nextNoticeRows(
      notices,
      { kind: 'unblocked', ...(causeKey ? { causeKey } : {}), ...(bannerLine ? { bannerLine: safeStatusText(bannerLine) } : {}) },
      noticeGate,
    );
    if (next.length === notices.length && next.every((row, index) => row === notices[index])) return false;
    notices = next;
    render();
    return true;
  };
  const pushInternalNotice = (line: string): void => {
    internalNotices = [...internalNotices, safeStatusText(line)].slice(-3);
  };
  // STATUSLINE-WIRE: the footer is the declarative status line (src/statusline/next-tui.ts); a broken user
  // statusline.yaml falls back to the default with one notice.
  const { createNextTuiStatusline, compactFooterTurn, displayCwd } = await import('../statusline/next-tui.js');
  const { runningBuild } = await import('../pty-shell/tui-run-state.js');
  const footerBuild = runningBuild();
  // ELN-ANSI-LOGO — the first-screen logo's fixed facts, decided once per process (colour level · theme · version).
  const { logoColorMode } = await import('./brand/eln-logo.js');
  const { turnBandTheme } = await import('./chat/turn-band-theme.js');
  const { versionLabel } = await import('../version/build-stamp.js');
  const logoFacts = { mode: logoColorMode(process.env, Boolean(process.stdout.isTTY)), theme: turnBandTheme(process.env),
    version: versionLabel(footerBuild).label };
  const { createFleetSegment } = await import('../statusline/sources/machines.js');
  // STATUSLINE-SOURCES-RESPONSIVE: the fleet segment (sources/machines.ts) — polled after the first paint.
  // The build stamp needs a git call: it too is looked up after the first footer has been painted, not on the boot path.
  const fleetSegment = createFleetSegment({ onChange: () => render() });
  // TUI-STATUS-3ROW row 3: the LLM account snapshot — read from its cache file off the render path; a stale file starts
  // one background `elanous usage status-cache` child (sources/llm-usage.ts). Started after the first paint.
  const { createLlmUsageSource } = await import('../statusline/sources/llm-usage.js');
  const llmUsage = createLlmUsageSource({ onChange: () => render() });
  const footerStatusline = createNextTuiStatusline({ build: footerBuild, cwd: () => process.cwd(), fleet: fleetSegment.value,
    afterFirstPaint: () => {
      void import('../version/build-stamp.js').then(({ buildCommitTime }) => {
        // Paint again when the stamp arrived: an idle screen has no other event that would show it.
        if (footerStatusline.setCommitTime(buildCommitTime(footerBuild))) render();
      }).catch(() => { /* no stamp */ });
      fleetSegment.start();
      llmUsage.start();
    } });
  if (footerStatusline.warning) pushNotice(footerStatusline.warning);
  // OP-CHANNEL-INGRESS ②③ — els provisioned THIS tab's ceo ingress (socket + per-tab secret in
  // the env): host the listener; one authenticated frame becomes the session's TURN INPUT (front
  // of the queue, never shell typing) and knocks the idle door. Absent env → inactive (fail-soft).
  void import('../agent-events/ceo-ingress-entry.js').then(async ({ wireCeoIngressEntry }) => {
    const listener = await wireCeoIngressEntry(process.env, {
      enqueueNotice: (text, source, meta) => {
        const notice = queue.enqueueNotice(text, source, { occurredAt: meta?.occurredAt ?? Date.now() });
        if (meta?.ceo) ceoNoticeRefs.set(notice.id, meta.ceo);
        return notice;
      },
      knock: () => { idleWakeDoor.knock('ceo-ingress'); },
      // JUD hold #122410 — the queue's terminal leaves (cancelled/superseded refuse: never turn input).
      onTransition: (notify) => queue.onTransition((item) => {
        if (item.status === 'queued') return; // never at transition time — a structural guard only
        if (item.status === 'cancelled' || item.status === 'superseded') ceoNoticeRefs.delete(item.id);
        notify({ id: item.id, status: item.status });
      }),
      // OP #122919 / JUD hold #122913 — the 👀 binds to ACTUAL TURN INTAKE: the TUI's
      // acknowledgement that a real turn accepted the notice as its input. The queue's
      // `delivered` transition fires at drain hand-out — before submission — so the answer
      // (and els' 👀) waits on this channel instead (accepted → answer(0) / failed·cancelled → refusal).
      onIntake: (notify) => onTurnIntake(notify),
    });
    if (listener) debug.log('agent-events', 'ceo-ingress-entry-on', { socketPath: listener.socketPath });
  }).catch((error) => {
    debug.log('agent-events', 'ceo-ingress-entry-failed', { error: error instanceof Error ? error.message : String(error) });
  });
  const observeSession = (
    sessionId: string,
    onBackground: typeof import('../tui-client/local-chat-turn.js').onLocalChatBackgroundStatus,
    onHealth: typeof import('../tui-client/local-chat-turn.js').onLocalChatSelfHealthStatus,
  ): void => {
    if (observedSessionId === sessionId) return;
    backgroundSubscription.stop?.();
    capsuleSubscription.stop?.();
    capsuleSubscription.stop = null;
    capsuleActivitySubscription.stop?.();
    capsuleActivitySubscription.stop = null;
    capsuleActivity.setSessionId(sessionId);
    pinnedAgents.setSessionId(sessionId);
    // CAPSULE-B1 (D12) — a finished background capsule queues one notice and knocks the idle door.
    // Same lazily loaded modules as the status sources (already cached when a session is observed).
    void Promise.all([import('../tui-client/local-chat-turn.js'), import('./capsule-done-knock.js'), import('./shell-watch-knock.js'),
      import('./orphan-completion-watch.js'), import('../agent/task-notification.js')])
      .then(([chat, knock, watch, orphans, taskQueue]) => {
        if (observedSessionId !== sessionId || capsuleSubscription.stop) return;
        const knockDeps = {
          sessionId,
          // INBOX-1D — the knock consults the shared gate first: a completion already claimed (queue row · mid-turn
          // box · bus lane) surfaces nowhere.
          seen: (sessionId: string, capsuleId: string) => noticeDedupe.seen(completionKey(sessionId, capsuleId)),
          enqueue: (event: import('../turn-capsule/contract.js').CapsuleDoneEvent, wake?: boolean) => childNotices.capsuleDone(event, event.endedAt, wake),
          knock: () => { idleWakeDoor.knock('capsule-done'); },
          busy: () => busy,
          enqueueMidTurn: (event: { kind: string; id: string; text: string }, onDrained?: () => void) => enqueueMidTurnEvent(sessionId, event, onDrained),
          removeQueuedNotice,
          // CAPSULE-DONE-WAKES-HAND — a seat (hand · coordinator) has no person to type the next line: every follow-up wakes.
          seat: seatPassiveFlush,
        };
        const stopDone = knock.wireCapsuleDoneKnock({ ...knockDeps, subscribe: chat.onLocalChatCapsuleEvent });
        // CAPSULE-DONE-WAKES-HAND — a completion the chat child persisted but whose frame never reached this TUI (child
        // replaced · TUI re-exec) goes through the same knock (graphs/policies/capsule-wake.yaml orphan_watch).
        const orphanWatch = orphans.startOrphanCompletionWatch({
          sessionId, policy: capsuleWakePolicy,
          read: () => taskQueue.readPersistedTaskNotifications(),
          stamp: () => orphans.persistedQueueStamp(taskQueue.resolveTaskNotificationPaths().persistencePath),
          deliver: (event) => { deadWait.done(event.capsuleId); knock.knockCapsuleDone(knockDeps, event, 'replay'); },
          // The dead-wait marker rides the watch's one timer (setinterval-registry: no second resident timer here).
          onTick: () => {
            const marker = deadWait.marker({ seat: seatPassiveFlush, busy });
            if (marker === deadWaitShown) return;
            deadWaitShown = marker;
            if (marker) { try { emitTurnLife('turn-life:dead-wait', { sessionId, after: capsuleWakePolicy.deadWaitMs }); } catch { /* observability is fail-open */ } }
            render();
          },
        });
        const stopChildExit = chat.onLocalChatChildExit(sessionId, (exit) => {
          // The exited child's OWN capsules will never send their frame: free their migrate/restart gate rows and remember
          // them. A replacement child's capsules stay (JUD #42260 must ②).
          const orphaned = deadWait.childExited(exit.capsuleIds);
          for (const capsuleId of exit.capsuleIds) activeShellCapsules.delete(capsuleId);
          try { emitTurnLife('turn-life:capsule-host-exited', { sessionId, orphaned }); } catch { /* observability is fail-open */ }
          if (orphaned > 0) orphanWatch.check();
        });
        const stopDeadWaitFeed = chat.onLocalChatCapsuleEvent(sessionId, (event) => {
          if (event.type === 'capsule-progress') deadWait.progress(event.capsuleId);
          else deadWait.done(event.capsuleId);
        });
        const stopWatch = watch.wireShellWatchKnock({ sessionId, subscribe: chat.onLocalChatCapsuleEvent,
          enqueue: (text, at) => queue.enqueueNotice(text, 'event-watch', { occurredAt: at }),
          knock: () => { idleWakeDoor.knock('event-watch'); },
        });
        const stopMigrationWait = chat.onLocalChatCapsuleEvent(sessionId, (event) => {
          if (event.kind !== 'shell') return;
          if (event.type === 'capsule-progress') activeShellCapsules.add(event.capsuleId);
          else activeShellCapsules.delete(event.capsuleId);
          // A pending migrate leaves through the normal turn-end door after the capsule-done notice turn.
        });
        // AUTOPILOT-HUMAN-GOAL — a background agent finished while a first-class goal is open: re-feed the goal (one turn).
        const stopAutopilotRefeed = chat.onLocalChatCapsuleEvent(sessionId, (event) => {
          if (event.type !== 'capsule-done' || !autopilot) return;
          try { queueAutopilotLine(autopilot.noteBackgroundDone(event), 'capsule-done'); }
          catch (error) { debug.log('autopilot', 'refeed-failed', { error: String(error).slice(0, 200) }); }
        });
        capsuleSubscription.stop = () => { stopDone(); stopWatch(); stopMigrationWait(); stopAutopilotRefeed();
          orphanWatch.stop(); stopChildExit(); stopDeadWaitFeed(); };
        // B3: the same frames, folded per capsule (tool arguments and outputs never enter the view).
        // Restack note: main's new guard system (tuiClosed/observedSessionId/id — cf. the health
        // subscription below) applies here too, and this wiring stays AFTER the capsule-done /
        // shell-watch / migration-wait subscriptions so the existing cleanup order is untouched.
        capsuleActivitySubscription.stop = chat.onLocalChatCapsuleEvent(sessionId, (event) => {
          if (tuiClosed || observedSessionId !== sessionId || id !== sessionId) return;
          if (event.type === 'capsule-progress') {
            try { emitTurnLife('turn-life:capsule-progress-received', { capsuleId: event.capsuleId, sessionId, kind: event.kind }); } catch { /* observability is fail-open */ }
          }
          // CAPSULE-FOOTER-ONCE (CEO 11-24 13:0x): a finished capsule leaves the footer and is written once into the transcript now.
          const finished = capsuleActivity.accept(event);
          if (pinnedAgents.accept(event)) composePinBlock();
          if (finished && messages.length > 0) {
            turnEndMarkers.set(sessionId, withCapsuleDone(turnEndMarkers.get(sessionId) ?? [], messages.length - 1, finished));
            debug.log('tui.capsule', 'done-to-transcript', { kind: finished.kind, status: finished.status, seconds: finished.seconds, afterMessageIndex: messages.length - 1 });
          } else if (finished) debug.log('tui.capsule', 'done-no-anchor', { kind: finished.kind, status: finished.status, line: finished.line.slice(0, 200) });
          render();
        });
      }).catch(() => { /* the doorbell is optional; the next-turn drain still delivers the result */ });
    healthSubscription.stop?.();
    healthSnapshot = null;
    backgroundSubscription.stop = onBackground(sessionId, (frame) => {
      if (frame === null) backgroundJobs.clear();
      else if (backgroundJobs.accept(frame) && id === sessionId) {
        // IDLE-WITH-WORK-CLAIM-FOR — an idle hand whose background starts / ends gets a fresh idle fact (KPI in or out).
        const running = backgroundRunning();
        if (!busy && (running > 0) !== (lastBackgroundRunning > 0)) { try { recordHandActivity(false, undefined, running); } catch { /* fed-state fail-open */ } }
        lastBackgroundRunning = running;
        try {
          agents = reconcileNestedAgentSnapshot(agents, (JSON.parse(frame) as { nestedAgents?: unknown }).nestedAgents);
        } catch { /* background status has its own validator */ }
      }
      if (id === sessionId && !busy) {
        session = loadSessionIncremental(sessionId);
        vanishReload ??= 'session-reload';
        messages = session ? displayAfterReload(sessionId, session.messages, 'background') : messages;
      }
      render();
    });
    healthSubscription.stop = onHealth(sessionId, (snapshot) => {
      if (tuiClosed || observedSessionId !== sessionId || id !== sessionId
        || (snapshot && snapshot.sessionId !== sessionId)) return;
      if (snapshot && healthSnapshot && snapshot.capturedAt < healthSnapshot.capturedAt) return;
      healthSnapshot = snapshot;
      render();
    });
    observedSessionId = sessionId;
  };
  // MISSION-FABRIC-REMOVAL(CEO 11-05) — /mission 은 지웠다. 미션 패브릭(autopilot 미션 스토어)은 시뮬레이션 장치로 새로 짓는다.
  const slashHandlers = new Map<string, (args: string[], context: SignalsSlashContext) => Promise<void>>();
  slashHandlers.set('signals', handleSignalsSlash);
  const handleStatus: NonNullable<ReturnType<typeof slashHandlers.get>> = async (_args, context) =>
    (await import('./branches/status.js')).runNextTuiStatusBranchRoute('/status', { addLines: (...lines) => context.chatLines.push(...lines), sessionId: id ?? undefined });
  slashHandlers.set('status', handleStatus);
  slashHandlers.set('st', handleStatus);
  slashHandlers.set('remaining', async (args, context) => (await import('./branches/remaining.js')).handleNextTuiRemainingSlash(args, context));
  slashHandlers.set('goal', async (args, context) => {
    const { handleGoalClearSlash } = await import('./goal-clear-slash.js');
    handleGoalClearSlash(args, context.chatLines, seatDrive, autopilot, refreshAutopilotChip);
  });
  // SESSION-AUTOPILOT — `/autopilot on [goal] | off | resume | hold | goals | status` calls the same controller as the tool.
  slashHandlers.set('autopilot', async (args, context) => {
    const { runAutopilotSlash } = await import('../session-autopilot/autopilot-slash.js');
    if (seatDrive.passive) { context.chatLines.push(`🚗 autopilot is off in a passive tab — ${seatDrive.banner ?? ''}`); return; }
    if (!autopilot) { context.chatLines.push('🚗 자율주행: 아직 준비 중 (깨움 문이 뜬 뒤 다시)'); return; }
    context.chatLines.push(...runAutopilotSlash(autopilot, args));
    refreshAutopilotChip();
    if (autopilot.isActive() && !busy) armAutopilotWake('slash');
  });
  // SEAT-TUI-SINGLETON-PASSIVE — `/seat [status]` · `/seat takeover [force]` (a person's explicit takeover of a driven seat).
  slashHandlers.set('seat', async (args, context) => {
    const { runSeatSlash } = await import('./seat-drive-wire.js');
    let out: { lines: string[]; restart: boolean };
    try { out = runSeatSlash(seatDrive, args); }
    catch (error) { context.chatLines.push(`seat: ${String(error).slice(0, 200)}`); return; }
    context.chatLines.push(...out.lines);
    if (out.restart && id) {
      debug.log('seat.drive', 'takeover', { seat: seatDrive.seat, force: args[1] === 'force', pid: process.pid });
      requestTuiSelfRestartNow(`seat-stop:migrate:${id}`, Date.now());
      injectKey(seatStopKey);
    }
  });
  const dispatchSlash = async (name: string, args: string[], context: SignalsSlashContext): Promise<boolean> => {
    const handler = slashHandlers.get(name);
    if (!handler) return false;
    await handler(args, context);
    return true;
  };
  const slashContext: SignalsSlashContext = {
    chatLines: activity,
    setChatScrollOffset: (value) => { scroll = Math.max(0, Math.min(value, maxScroll)); },
    muted: (text) => text,
    accent: (text) => text,
    text: (text) => text,
    error: (text) => text,
    warning: (text) => text,
    info: (text) => text,
  };
  // Load the presentation leaf before rendering without adding to the audited static entry imports.
  const { nextTuiShortStatus } = await import('./chat/status-line.js');
  // RAIL-STALE-TUI-HEAD: after a rail update this process may still run the old version dir; show
  // «⟳ 재기동 필요» before app_build hits the bridge head check. Checked at boot and on turn start only.
  const { codeRevision } = await import('../version/code-revision.js');
  const { createStaleInstallWatch, detectStaleInstall } = await import('../version/stale-install.js');
  const bootHead = codeRevision();
  const { startElsBuildReporter } = await import('../els/build-reporter.js');
  const stopElsBuildReporter = startElsBuildReporter(bootHead);
  const staleInstall = createStaleInstallWatch({ detect: () => detectStaleInstall({ runningHead: bootHead }) });
  staleInstall.check();

  // TURN-START-BLOCK-REST — 턴 경계 recorder: showNextTui → runLocalChatTurn 위임 턴의
  // 시작 경계(begin)와 첫 응답 경계(end · stream-open)를 세션 키로 열고 닫아
  // debug.log('tui.turn-start', 'segments', …) 줄 한 개로 남긴다. 박동은 전용 input-lag
  // 프로브(20ms·unref)의 것만 읽는다 — 키 지연 계측(noteKey/notePaint) 등록은 바로 아래
  // inputLagProbe 가 맡는다(별개 인스턴스 · 창이 겹친다). recorder·프로브 타이머는 모두 unref 라 teardown 이 기다리는 대상에 들지 않고, dispose 는
  // 부르지 않는다 — 닫힌 턴의 줄은 박동 두 번 뒤 지연 emit 되므로 dispose 가 그 줄을 끊는다.
  const turnStartBeats = createInputLagProbe({ log: () => {}, isBusy: () => busy });
  // ⌨️ TUI-TYPING-LAG-OBS — 키→칠 ms ⊕ 턴 시작 창 루프 지연(`tui.input-lag`) 등록. 클래식
  // 대시보드(src/dashboard/index.ts)와 같은 배선: 등록이 없으면 noteKey/notePaint 훅이
  // 전부 noop 이라 원격 호스트 실측처럼 줄이 0건으로 나온다. heartbeat 는 위 turnStartBeats 것을
  // 재활용하지 않는다 — 등록 프로브가 칠까지 잰다(창이 겹친다). teardown 에서 해제·dispose.
  const { createInputLagRepair, repairInputLag } = await import('./input-lag-repair.js');
  const inputLagRepair = createInputLagRepair();
  const inputLagProbe = createInputLagProbe({
    onKeyToPaint: (ms) => { if (id) inputLagRepair.note(id, ms); },
    isBusy: () => busy,
    log: (category, event, data) => { debug.log(category, event, { ...data }); },
  });
  setInputLagProbe(inputLagProbe);
  dashboardRuntime.setTurnStartSegments(dashboardRuntime.createTurnStartSegments({
    beats: turnStartBeats.beats,
    log: (category, event, data) => { debug.log(category, event, data); },
    isBusy: () => busy,
  }));

  // ⌨️ TUI-NEXT-KEYSTROKE-COST (OP #132091 PR-1): idle 키 입력의 입력줄-only 빠른 칠 캐시.
  // 서명(문자열)+참조(메시지·에이전트·스트림·툴행·헬스)이 같고 TTL 안이면 프롬프트 행만 다시 조립해
  // paintScreen 으로 통과시키고 전신 재조립(prepareHistory → renderNextTuiEntryFrame)을 건너뛴다.
  // 칠 이외 입력이 바뀌면 서명이 어긋나 느긋한 전신 render() 로 돌아가고, 캐시는 TTL 뒤 만료돼
  // 배경 갱신(헬스·커밋시각·작업 칸 회전)의 오래된 화면 상한을 묶는다.
  type InputLineFastFrame = {
    sig: string;
    refs: { messages: readonly SerializedMessage[]; agents: unknown; streamPreview: unknown; visibleToolActivity: unknown; healthSnapshot: unknown };
    at: number; promptMaxRows: number; promptLineCount: number; promptRow: number;
    before: readonly string[]; after: readonly string[];
    compact?: { rowsAbove: number; headerLen: number; retained: number | undefined };
    // ELN-TUI-TYPING-LATENCY — the cache always mirrors the last paint (renderFrame takes it and puts it back only
    // after an eligible paint). `idle` = the idle fast path may use it (sig ⊕ refs ⊕ TTL as before); a busy prompt
    // edit only needs the same geometry: the rows around the prompt are exactly what is on screen now.
    idle: boolean; geo: string; welcome: boolean;
  };
  let inputLineFastFrame: InputLineFastFrame | null = null;
  /** Set by the key loop for a render whose only change is the composer text (a typed or erased character). */
  let promptEditRender = false;
  const INPUT_LINE_FAST_TTL_MS = 1_000; // 캐시 수명(ms) — 배경 재칠 상한 (출처: #132091)
  const inputLineFastSig = (columns: number, rows: number, chatColumns: number, statusText: string, messagesLength: number,
    noticesJoined: string, internalJoined: string, activityJoined: string, queueCount: number, queueItems: number,
    bgRunning: number, bgPending: number, welcome: number, badge: string): string =>
    `${columns}│${rows}│${chatColumns}│${statusText}│${messagesLength}│${noticesJoined}│${internalJoined}│${activityJoined}│${queueCount}│${queueItems}│${bgRunning}│${bgPending}│${welcome}│${badge}`;

  // ⌨️ TUI-NEXT-KEYSTROKE-COST (OP #132091 PR-2): busy 칠 60fps 프레임 상한.
  // 스트리밍 델타(onPreview)·250ms 턴 타이머·상태줄 변경이 저마다 곧바로 render() 를
  // 부르면 한 프레임 안에 칠이 겹쳐 나간다(합성 실측 원격 호스트 · /tmp/fps-diag3-out.log: 최소 간격 2.8ms·8ms).
  // busy 중 칠은 이 게이트를 지난다: 마지막 칠로부터 한 프레임(16.7ms)이 지나지 않았으면
  // 프레임 경계로 미루고, 이미 예약된 칠이 있으면 합친다(마지막 상태로 한 번).
  // 턴 시작 첫 칠(A207 즉시)·종결 칠(onSettled)·idle 입력줄 칠(PR-1)은 게이트 밖 그대로다.
  // TUI-LONG-PASTE-SPIN — main-loop watchdog: in-loop degrade at 3 × 5 s stalled samples, off-loop diagnostic ⊕
  // resume restart at 30 s without a heartbeat (loop-watchdog.ts · loop-watchdog-worker.ts).
  const loopWatchdog = createLoopWatchdog({
    onStall: (ms) => { if (id) inputLagRepair.noteStall(id, ms); },
    log: (category, event, data) => debug.log(category, event, { ...data, sessionId: id ?? undefined }, { level: event === 'recovered' ? 'info' : 'warn' }),
    onDegrade: () => { status = 'Screen is slow · showing recent rows only until it recovers'; },
  });
  let loopWatchdogWorker: LoopWatchdogWorkerHandle | null = null;
  let loopWatchdogSession: string | null = null;
  void startLoopWatchdogWorker({ diagDir: joinPath(elanousStateRoot(), 'tui-loop-stall') }).then((handle) => {
    if (!handle) return;
    if (tuiClosed) { handle.dispose(); return; }
    loopWatchdogWorker = handle;
    loopWatchdog.attach(handle.shared, handle.base);
    handle.onDiagnostic((diagnostic) => debug.log(LOOP_STALL_CATEGORY, 'hard-stall', diagnostic, { level: 'error' }));
    handle.arm(true);
  });
  const BUSY_FRAME_MS = 1_000 / 60; // 60fps 프레임 창(ms) = 1000/60 (출처: #132091)
  let busyFrameLastPaintAt = 0;
  let busyFrameScheduled = false;
  // TUI-LONG-PASTE-SPIN — the gap runs from the END of the last busy paint and grows with its cost (2×): a frame that
  // costs more than the window can no longer chain paints back to back and starve keys, timers and the watchdog.
  // A degraded loop (loop watchdog) paints a running turn at most once a second.
  let busyFrameCostMs = 0;
  const busyFrameGapMs = (): number => Math.max(BUSY_FRAME_MS, busyFrameCostMs * 2, loopWatchdog.degraded() ? 1_000 : 0);
  const paintBusyFrame = (): void => {
    const started = performance.now();
    render();
    busyFrameLastPaintAt = performance.now();
    busyFrameCostMs = busyFrameLastPaintAt - started;
  };
  const renderBusyCapped = (): void => {
    const sinceLast = performance.now() - busyFrameLastPaintAt;
    const gap = busyFrameGapMs();
    if (sinceLast >= gap) {
      paintBusyFrame();
      return;
    }
    if (busyFrameScheduled) return;
    busyFrameScheduled = true;
    setTimeout(() => {
      busyFrameScheduled = false;
      paintBusyFrame();
    }, gap - sinceLast);
  };
  const render = (): void => {
    // Observe restored drafts as soon as they are displayed, not only when a wake
    // first asks the door: otherwise that wake starts an extra idle window.
    draftLastHumanKeyAt();
    const started = performance.now();
    loopWatchdog.phase('render');
    try { renderFrame(); }
    finally {
      loopWatchdog.frame(performance.now() - started);
      loopWatchdog.phase('idle');
      // The restart plan follows the session on screen (a hard-stall restart resumes exactly this conversation).
      if (loopWatchdogWorker && id && loopWatchdogSession !== id) {
        loopWatchdogSession = id;
        loopWatchdogWorker.setRestart({ sessionId: id,
          argv: planStallRestartArgv({ execPath: process.execPath, scriptPath: process.argv[1] ?? '', args: process.argv.slice(2), sessionId: id }) });
      }
    }
  };
  const renderFrame = (): void => {
    const promptEdit = promptEditRender;
    promptEditRender = false;
    const fastCandidate = inputLineFastFrame;
    inputLineFastFrame = null;
    composePinBlock();
    slashPickerVisible = false;
    const nextCompactMode = (process.stdout.rows || 24) <= compactHeight;
    if (nextCompactMode !== compactMode) {
      const returningToCompact = nextCompactMode;
      compactMode = nextCompactMode;
      setTuiAltScreen(!compactMode);
      compactPainter.invalidateViewport(returningToCompact);
      if (returningToCompact) compactReturnPending = true;
    }
    if (sidetabRemoteFrame !== null) {
      const columns = process.stdout.columns || 80;
      const rows = process.stdout.rows || 24;
      const footer = fitLogLine(` ${englishFooterText(status)} `, Math.max(1, columns));
      const body = remoteFrameRows(sidetabRemoteFrame, columns, rows - 1);
      paintScreen([...Array(Math.max(0, rows - 1 - body.length)).fill(''), ...body, `\x1b[7m${footer}\x1b[0m`], rows, 1, columns, rows);
      return;
    }
    const columns = process.stdout.columns || 0;
    const rows = process.stdout.rows || 0;
    if (columns < 20 || rows < 6) {
      paintScreen([fitLogLine('Terminal too small · q quit', Math.max(1, columns))], 1, 1, columns, rows);
      return;
    }
    // A narrow or short terminal has no room beside the chat: the requested detail covers the screen until Esc.
    const graphOverlay = graphDetail.overlay(columns, rows, compactMode);
    if (graphOverlay) {
      const footer = fitLogLine(` ${englishFooterText(status)} `, Math.max(1, columns));
      paintScreen([...graphOverlay, `\x1b[7m${footer}\x1b[0m`], rows, 1, columns, rows);
      return;
    }
    if (sidetabOpen && columns < 34) {
      sidetabOpen = false;
      sidetabMode = 'list';
      status = '터미널 폭이 줄어 사이드탭을 닫았습니다';
      if (sidetabRefreshTimer !== null) {
        clearInterval(sidetabRefreshTimer);
        sidetabRefreshTimer = null;
      }
      stopElsFeed();
    }
    if (compactMode) setTuiMouseCapture(sidetabOpen);
    const sidetabWidth = sidetabOpen ? sidetabApi!.sidetabWidthForTerminal(columns) : 0;
    // GRAPH-VIEW-DETAIL-SIDETAB: the requested detail is a panel to the right of the chat.
    const graphDetailColumns = graphDetail.columns(columns);
    const chatColumns = columns - sidetabWidth - (sidetabOpen ? 1 : 0) - graphDetailColumns - (graphDetailColumns > 0 ? 1 : 0);
    // ⌨️ TUI-NEXT-KEYSTROKE-COST (OP #132091 PR-1): idle 입력줄-only 빠른 칠 — 서명·참조·TTL 이 모두 맞으면
    // 프롬프트 행만 다시 조립해 칠하고 전신 재조립을 건너뛴다(키→칠 p95 < 5ms 목표). 줄 수가 바뀌는 편집
    // (줄바꿈 발생)은 프레임 줄 수가 흔들리므로 느긋한 전신 경로로 돌아간다.
    // ELN-TUI-TYPING-LATENCY — while a turn runs, a prompt-only edit (promptEdit) takes the same path: the cached rows
    // around the prompt are the last paint, so only the prompt rows change. Newer turn output arrives with the next
    // capped busy frame (renderBusyCapped), which repaints everything and refreshes the cache.
    const fastLayout = fastCandidate !== null && !sidetabOpen && graphDetailColumns === 0 && scroll === 0 && focus === 'input'
      && !slashPicker && stopConfirmationSelection === null && !queuePanel && !providerPicker?.panel && !atFileInput.current?.panel
      && !shellApproval.active() && !harnessAskUser.active() && !sidetabAttachments?.hasModal()
      && (compactMode ? fastCandidate.compact !== undefined : fastCandidate.compact === undefined);
    const idleFast = fastLayout && fastCandidate!.idle && !busy && !streamPreview && !pendingEcho
      && fastCandidate!.refs.messages === messages && fastCandidate!.refs.agents === agents
      && fastCandidate!.refs.streamPreview === (streamPreview ?? null) && fastCandidate!.refs.visibleToolActivity === visibleToolActivity
      && fastCandidate!.refs.healthSnapshot === (healthSnapshot ?? null)
      && performance.now() - fastCandidate!.at < INPUT_LINE_FAST_TTL_MS
      && ((bgFast) => fastCandidate!.sig === inputLineFastSig(columns, rows, chatColumns, status, messages.length,
        notices.join('·'), internalNotices.join('·'), activity.join('·'), queue.count, queue.items.length,
        bgFast?.running ?? -1, bgFast?.pending ?? -1, welcomePending ? 1 : 0, `${executionModelBadge ?? ''}│${autopilotPins.join('·')}│${toolRunsExpanded ? 1 : 0}`))(backgroundJobs.snapshot());
    const busyFast = fastLayout && !idleFast && busy && promptEdit
      && fastCandidate!.geo === `${columns}│${rows}│${chatColumns}` && fastCandidate!.welcome === welcomePending;
    if (fastCandidate && (idleFast || busyFast)) {
      const promptFast = composerViewport(input.editor, { columns: chatColumns, maxRows: fastCandidate.promptMaxRows });
      if (promptFast.lines.length === fastCandidate.promptLineCount) {
        const linesFast = [...fastCandidate.before, ...promptFast.lines, ...fastCandidate.after];
        if (compactMode && fastCandidate.compact) {
          // Compact 칠도 같은 원리: 프롬프트 줄만 갈아끼워 캐시된 칠 인자로 viewport painter 를 통과시킨다.
          compactPainter.paint(linesFast, promptFast.cursorCol, rows, columns, fastCandidate.compact.rowsAbove,
            fastCandidate.promptRow + promptFast.cursorRow, fastCandidate.compact.headerLen,
            undefined, undefined, fastCandidate.compact.retained);
        } else {
          paintScreen(linesFast, fastCandidate.promptRow + promptFast.cursorRow, promptFast.cursorCol, columns, rows);
        }
        inputLineFastFrame = fastCandidate;
        return;
      }
    }
    const backgroundLine = noticeGate.backgroundRow(backgroundJobs.line());
    const staleInstallLine = staleInstall.marker();
    noticeGate.noteSticky(staleInstallLine);
    let modelBadgeResolutionFailed = false;
    const resolveModelBadgeSafely = (): string | undefined => {
      try {
        return resolveExecutionModelBadge?.();
      } catch {
        // Model/config status is optional; a transient config read must not
        // make the interactive renderer fail. Clear the resolver so the next
        // render can retry after the underlying state recovers.
        resolveExecutionModelBadge = undefined;
        executionModelBadgeLoading = false;
        modelBadgeResolutionFailed = true;
        return undefined;
      }
    };
    if (resolveExecutionModelBadge) {
      // The active route/config can change between turns; keep the footer badge
      // aligned with the model that the next turn will actually use.
      executionModelBadge = resolveModelBadgeSafely();
    } else if (!executionModelBadgeLoading) {
      executionModelBadgeLoading = true;
      void import('./chat/execution-badge.js').then(({ resolveDashboardExecutionBadge }) => {
        resolveExecutionModelBadge = resolveDashboardExecutionBadge;
        executionModelBadge = resolveModelBadgeSafely();
        if (!modelBadgeResolutionFailed && !tuiClosed) render();
      }).catch(() => {
        // Let a later render retry a failed lazy load instead of leaving the
        // badge permanently unavailable for this TUI session.
        executionModelBadgeLoading = false;
      });
    }
    // A «n steer pending» status follows the queue; a stale claim is corrected once and observed.
    const liveStatusForQueue = (): string => {
      const live = liveSteerStatus(status, queue.steerCount, busy);
      if (live.stale) {
        debug.log('tui.next', 'steer-status-stale', { shown: status.split(' · ')[0], steering: queue.steerCount, busy });
        status = live.text;
      }
      return live.text;
    };
    // CAPSULE-DONE-WAKES-HAND — the dead-wait literal (hand-stall.yaml screen_hints → run-doctor ladder) shows with or
    // without a seat mail line: the header rows are built in one place (nextTuiHeaderRows).
    const header = nextTuiHeaderRows({ title: NEXT_TUI_TITLE, seatHeadline: seatMailHeader(healthSnapshot, wakeup),
      deadWaitMarker: deadWaitShown, columns: chatColumns, fit: fitLogLine });
    const rawTurnStatus = busy && activeShellCalls.size > 0
      ? 'Bash 실행 · Esc 취소'
      : busy && activeToolCalls.size > 0
        ? '도구 실행 · Esc 취소'
        : !busy && focus === 'log'
          ? `로그 탐색 · ↑↓ 스크롤${toolFoldBlockStarts(messages, chatColumns).length > 0 ? ' · Enter 접기/펼치기' : ''} · Esc 입력`
          : liveStatusForQueue();
    const turnStatusBase = isNextTuiContextCountStatus(rawTurnStatus) ? '' : nextTuiStatusAfterWelcome(rawTurnStatus);
    const background = backgroundJobs.snapshot();
    const backgroundTasks = background ? background.running + background.pending : 0;
    const activeShellApproval = shellApproval.active();
    const approvalViewport = activeShellApproval
      ? shellApprovalCommandViewport(activeShellApproval.command, columns, sidetabOpen ? sidetabWidth : 0, rows, activeShellApproval.scroll)
      : null;
    const approvalCommandLines = approvalViewport?.lines ?? [];
    const approvalPageSize = approvalViewport?.pageSize ?? 1;
    const approvalScroll = approvalViewport?.scroll ?? 0;
    const attachmentLines = contextAttachmentArea.flatMap((line) => wrapLogLines(safeStatusText(line), chatColumns));
    const attachmentContent = attachmentLines.slice(1);
    // B3: at most a few folded capsule rows, never more than the screen leaves for chat (CX-1 handoff patch).
    // AUTOPILOT-TASK-GOAL-PIN — pinned agent rows replace the footer's own «🤖 N running» row (no double report).
    const pinnedAgentsShown = pinnedAgents.hasVisible((capsuleId) => queue.capsuleConsumed(capsuleId));
    const capsuleLines = capsuleActivity.runningLines().filter((line) => !(pinnedAgentsShown && line.startsWith('🤖'))).slice(-Math.max(1, rows - 8));
    // TUI-STATUS-3ROW: the default bottom status is two rows on a tall screen (seat · work).
    const statusRowsActive = !footerStatusline.custom && footerStatusline.position === 'bottom';
    // Row 3 (accounts · host load) from 24 rows: cached numbers only (sources/llm-usage.ts · fleet poller hosts).
    const accountsRow = statusRowsActive && rows >= STATUS_THREE_ROWS_MIN_HEIGHT
      ? accountsRowLine({ snapshot: llmUsage.current(), hosts: fleetSegment.hosts(), nowMs: Date.now() }, chatColumns) : null;
    const localActiveChildren = agents.filter(({ status: agentStatus }) => agentStatus === 'running' || agentStatus === 'background').length;
    const subagentMaxLines = Math.max(1, Math.floor(Math.max(2, rows - 8) / 2));
    const subagentStatus = readTuiSubagentStatusFromBridge(
      getActiveAgentWorkerBridge(),
      [id, session?.meta?.id, process.env.ELS_PANE_ID],
      localActiveChildren,
      { maxLines: subagentMaxLines, maxAgeMs: subagentStatusMs },
    );
    const statusRowCount = (statusRowsActive && rows >= STATUS_TWO_ROWS_MIN_HEIGHT ? (accountsRow ? 3 : 2) : 1) + capsuleLines.length + subagentStatus.footerLines.length + (backgroundLine ? 1 : 0) + (staleInstallLine ? 1 : 0);
    const attachmentRowLimit = Math.max(1, Math.min(6, rows - header.length - statusRowCount - 1));
    const attachmentBodyRows = Math.max(1, attachmentRowLimit - 1);
    contextAttachmentScrollStep = attachmentBodyRows;
    contextAttachmentScrollPages = Math.max(1, Math.ceil(attachmentContent.length / attachmentBodyRows));
    contextAttachmentScrollMax = (contextAttachmentScrollPages - 1) * attachmentBodyRows;
    contextAttachmentScroll = Math.max(0, Math.min(contextAttachmentScroll, contextAttachmentScrollMax));
    contextAttachmentScrollPage = Math.floor(contextAttachmentScroll / attachmentBodyRows) + 1;
    const attachmentOverflow = contextAttachmentScrollMax > 0;
    const rawAttachmentHint = attachmentOverflow && focus === 'input' && !atFileInput.current?.isOpen && !slashPicker && !activeShellApproval
      ? `Attachments ${contextAttachmentScrollPage}/${contextAttachmentScrollPages} · PgUp/PgDn`
      : null;
    const statusMinimumWidth = Bun.stringWidth(`실패·미·Q${queue.count}·B${backgroundTasks}`);
    const hintWidth = chatColumns - statusMinimumWidth - Bun.stringWidth(' · ');
    const attachmentHint = rawAttachmentHint && hintWidth > 0
      ? [
          rawAttachmentHint,
          `${contextAttachmentScrollPage}/${contextAttachmentScrollPages} PgUp/PgDn`,
          'PgUp/PgDn',
          `Attachments ${contextAttachmentScrollPage}/${contextAttachmentScrollPages}`,
          'Attachments',
        ].find((candidate) => Bun.stringWidth(candidate) <= hintWidth) ?? null
      : null;
    const statusWidth = Math.max(1, chatColumns - (attachmentHint ? Bun.stringWidth(`${attachmentHint} · `) : 0));
    const statusInput = {
      turnState: turnStatusBase,
      model: statusModelWithFallback(id, readNextTuiStatusModel(id ?? undefined, session?.meta)),
      queued: queue.count + heldNotices.length,
      steering: queue.steerCount,
      backgroundTasks,
      width: statusWidth,
      elapsedMs: id === telemetrySessionId ? turnElapsedMs : undefined,
      measuredUsage: id === telemetrySessionId ? measuredUsage : undefined,
      // 출처: #37786 — classic의 본문 문자/4 추정과 공급자 실측 값을 구분한다.
      estimatedOutputTokens: busy && id === telemetrySessionId && streamedOutputChars !== undefined
        ? Math.ceil(streamedOutputChars / 4) : undefined,
    };
    const statusLineDrawn = footerStatusline.render(statusInput);
    // Logic below reads the old footer text (facts); the screen shows the whole declarative line.
    const statusLine = statusLineDrawn.facts;
    // QUEUE-FINISH-FIRST — one compact chip while ordinary mail waits for the current work.
    const heldChipText = heldChip(finishFirst.heldCount());
    const draftChipText = isIdleDraft(input.editor.text, draftLastHumanKeyAt(), Date.now()) ? '✎ 초안 보존' : null;
    // The turn-end summary replaces only the idle input status; log navigation keeps its own guide.
    // While the log is at the bottom the same text is already the transcript's turn-end marker, so the
    // footer repeats it only when the marker has scrolled out of view (no duplicate «Worked for» rows).
    const showTurnEnd = !busy && focus !== 'log' && scroll > 0 && lastTurnEndStatus?.sessionId === id;
    const scrollHint = stickyScrollHint(scroll, stickyMemo?.unseenRows ?? 0);
    const turnStatus = [scrollHint, showTurnEnd
      ? lastTurnEndStatus!.text : [draftChipText, statusLine, autopilotChip, heldChipText, attachmentHint].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');
    const attachmentFooter = attachmentLines.length
      ? [attachmentLines[0]!, ...attachmentContent.slice(contextAttachmentScroll, contextAttachmentScroll + attachmentBodyRows)]
      : [];
    const withAttachmentFooter = (lines: string[]): string[] => [...attachmentFooter, ...lines];
    const livenessView = busy && id === telemetrySessionId ? nodeLivenessTui.view(Date.now()) : null;
    const graphFooterLine = nodeLivenessFooterLine(livenessView, graphProgressLine, chatColumns);
    const compactStatusInput = { ...statusInput, model: statusModelWithFallback(id, nextTuiFooterModel(id ?? undefined, statusInput.model, executionModelBadge, id ? lastAnsweredModel(id) : null)), width: chatColumns };
    // DESIGN §2b (CEO 11-18): the status line sits under the input, the last row, by default (`position: bottom`); the
    // progress row above the input says the turn, so while one runs the bottom line drops its turn clause.
    const statusAtBottom = footerStatusline.position === 'bottom';
    // Only a plain phase is dropped (the progress row says it); an action answer in the turn slot stays.
    const omitTurn = statusAtBottom && busy && nextTuiTurnIsPhase(statusInput.turnState);
    const compactTurnBase = showTurnEnd ? lastTurnEndStatus!.text : compactFooterTurn({
      welcomePending,
      // The attachment hint on its own (#38292 REVIEW-1 ①): glued after the footer sentence it was the first thing
      // cut on an 80-column line. (The old nextTuiCompactActionStatus passed the whole English sentence through —
      // «Turn Turn done …» — so the compact branch no longer uses it.)
      attachmentHint: [draftChipText, heldChipText, attachmentHint].filter(Boolean).join(' · ') || null,
      // At the bottom during a turn the progress row says the turn; the compact facts (children, hints) stay (#38392 REVIEW-1 ①).
      shortTurn: omitTurn ? '' : nextTuiShortStatus(compactStatusInput).turn,
      activeChildren: subagentStatus.runningChildrenCount,
    });
    const compactTurn = scrollHint ? [scrollHint, compactTurnBase].filter(Boolean).join(' · ') : compactTurnBase;
    // NEXT-TUI-FOOTER-24-ROWS: the declarative line on compact screens too (cwd · version stay on an 80×24 terminal);
    // the compact-only facts take the turn's place (statusline/next-tui.ts compactFooterTurn). The compact line keeps
    // its model: the execution badge (the model the next turn will use) when known.
    const statusRow: string | undefined = rows <= compactHeight
      // While a turn runs the bottom line drops the turn's own fields; a replacement in the turn slot (children, a hint)
      // stays (#38392 r2 ②).
      ? footerStatusline.render(compactStatusInput, compactTurn, omitTurn).shown
      // The turn-end summary or the attachment hint replaces only the turn part; the cwd, the version and a user
      // layout's other segments stay (the declarative line is drawn again with that text in the turn's place).
      : turnStatus
        ? (turnStatus === statusLine
          ? (omitTurn ? footerStatusline.render({ ...statusInput, width: chatColumns }, undefined, true).shown : statusLineDrawn.shown)
          // During a turn at the bottom, a hint replaces the slot on its own (the sentence it was glued to is the turn).
          : footerStatusline.render({ ...statusInput, width: chatColumns },
            omitTurn && attachmentHint && !showTurnEnd ? attachmentHint : turnStatus, omitTurn).shown)
        : undefined;
    const statusFooter = [
      ...(staleInstallLine ? [fitLogLine(staleInstallLine, chatColumns)] : []),
      ...capsuleLines.map((line) => fitLogLine(line, chatColumns)),
      ...subagentStatus.footerLines.map((line) => fitLogLine(line, chatColumns)),
      ...(backgroundLine ? [fitLogLine(backgroundLine, chatColumns)] : []),
      // ELS P0 (OP #127947 · #127912): each utterance waiting out the running turn gets its own dim row
      // above the input — the original text, the «나:» identity and the «대기 i/n» waiting mark — before
      // ↑ opens the queue panel; the panel's Enter edit is the full-text path for what a narrow row cut.
      // HUMAN-INPUT-FIRST PR-B — bright (bold head · accent rows, never dim) · «Ns · joins at the next tool boundary ·
      // Ctrl+Enter» while a turn runs. Machine waits keep their dim surfaces.
      ...queueWaitRows(queue.items, rows <= compactHeight,
        busy ? oldestWaitSeconds(queue.items.filter((item) => item.kind === 'user'), Date.now()) : null)
        .map((row) => paintQueueWaitRow(fitLogLine(row, chatColumns))),
      ...(busy && graphFooterLine && graphViewShowsHint(graphViewMode) ? [fitLogLine(englishFooterText(graphFooterLine), chatColumns)] : []),
      ...(rows > compactHeight && welcomePending ? [fitLogLine('Enter send · Esc cancel · Ctrl+Q quit', chatColumns)] : []),
      ...(statusRow !== undefined && !statusAtBottom ? [statusRow] : []),
      // AUTOPILOT-TASK-GOAL-PIN — task goals sit at the bottom of the chat area, right above the input (max 3 + expired).
      ...autopilotPins.map((row) => (row.startsWith('⌛') || row.startsWith(' ') ? C.dim(fitLogLine(row, chatColumns)) : fitLogLine(row, chatColumns))),
    ];
    // TUI-STATUS-3ROW v1 (CEO 11-24): with the default definition the bottom status is the seat row (autopilot · seat ·
    // goal · model once · build) over the work row (attention · turn state · counters); the turn's elapsed and tokens
    // live in the progress row above the input. A user statusline.yaml keeps the declarative line above.
    const bottomStatusRows: readonly string[] | undefined = statusRowsActive
      ? renderStatusRows({
          width: chatColumns, height: rows,
          attention: [draftChipText, scrollHint, showTurnEnd ? lastTurnEndStatus!.text : null,
            rows <= compactHeight && welcomePending ? 'Enter send · Esc cancel · Ctrl+Q quit' : null, heldChipText, attachmentHint],
          // The turn state stays a word in the work row (els reads «Turn running»); a plain phase during a turn is the
          // progress row's job.
          state: showTurnEnd || omitTurn ? '' : nextTuiShortStatus(compactStatusInput).turn,
          autopilot: autopilotChip, seat: displayCwd(process.cwd()).leaf,
          model: nextTuiShortStatus(compactStatusInput).model, build: footerStatusline.buildShort(),
          queued: statusInput.queued, steering: statusInput.steering, background: backgroundTasks,
          children: subagentStatus.runningChildrenCount,
          needsHuman: needsHuman.activeBlockId() ? 1 : 0,
        }).rows
      : statusRow !== undefined && statusAtBottom ? [statusRow] : undefined;
    const bottomStatusRow = bottomStatusRows?.[0];
    if (queuePanel && queue.count === 0) { queuePanel = null; queuePanelViewing = null; }
    // ELS-QUEUE-WAIT-DISPLAY r2 (OP #128306 ② · JUD-B #128270): the read-only full-text view over the
    // queue list — v opens it, nothing here cancels or sends; Enter edit stays the list's own path. The
    // scroll is clamped to what fits and written back (queueFullTextView), so the cursor never floats.
    let queueViewLines: string[] | null = null;
    if (queuePanel && queuePanelViewing) {
      const viewing = queuePanelViewing;
      const viewMax = Math.max(1, Math.min(INLINE_PANEL_MAX_ROWS, rows - header.length - 2));
      const view = queueFullTextView(queue.items, viewing, chatColumns, Math.max(1, viewMax < 3 ? viewMax : viewMax - 2));
      if (!view) queuePanelViewing = null;
      else {
        viewing.scroll = view.scroll;
        queueViewLines = [
          fitLogLine(view.position ? `${view.title} · ${view.position}` : view.title, chatColumns),
          ...view.lines.map((line) => fitLogLine(line, chatColumns)),
          fitLogLine(view.hint, chatColumns),
        ];
      }
    }
    const panelSpec = queueViewLines
      ? null
      : queuePanel
      ? queuePanelSpec(queue.items, queuePanel.selected)
      : providerPicker?.panel
      ? providerPicker.panel
      : atFileInput.current?.panel
      ? atFileInput.current.panel
      : slashPicker
        ? {
            title: slashPicker.kind === 'model-arg' ? '/model' : '/ Commands',
            rows: slashPicker.candidates.map((candidate) => ({ label: candidate.value, description: candidate.description })),
            selected: slashPicker.selected,
            hint: slashPicker.kind === 'model-arg' ? '↑↓ select · Tab complete · Enter switch · Esc close' : '↑↓ select · Tab complete · Enter run · Esc close',
          }
        : stopConfirmationSelection !== null
          ? {
              title: stopConfirmationKind === 'long-shell' ? 'Confirm stopping long shell' : 'Confirm stopping turn',
              rows: [{ label: 'y. stop' }, { label: 'n. continue' }],
              selected: stopConfirmationSelection,
              hint: 'y/n answer · default N · Enter=continue · Esc close',
            }
          : null;
    slashPickerVisible = Boolean(slashPicker && !atFileInput.current?.isOpen && !activeShellApproval);
    const footer = withAttachmentFooter(activeShellApproval
      ? [
          fitLogLine(englishFooterText(shellApprovalPromptTitle(activeShellApproval.kind)), chatColumns),
          ...approvalCommandLines.slice(approvalScroll, approvalScroll + approvalPageSize).map((line) => fitLogLine(line, chatColumns)),
          fitLogLine(`Command ${approvalScroll + 1}-${Math.min(approvalCommandLines.length, approvalScroll + approvalPageSize)} / ${approvalCommandLines.length} · ↑↓ view content`, chatColumns),
          fitLogLine(englishFooterText(shellApprovalPromptHelp(activeShellApproval.kind)), chatColumns),
        ]
      : queueViewLines
      ? queueViewLines
      : panelSpec
      // The panel gets only the rows left after the header, one conversation row and the input row; a six-row terminal is
      // `crowded` (title/hint/separator omitted, first candidate and the input stay visible) instead of clipping the top.
      ? formatInlinePanel({ ...panelSpec, title: englishFooterText(panelSpec.title), hint: englishFooterText(panelSpec.hint) },
        Math.max(1, Math.min(INLINE_PANEL_MAX_ROWS, rows - header.length - 2))).map((line) => fitLogLine(line, chatColumns))
      : statusFooter);
    // TUI-FOOTER-BREATHING-ROOM (CEO r2): on a roomy screen the bottom area breathes — ③ one margin row
    // after the conversation and ② one blank row above the input, the old separator right over the input,
    // the input, then ① a thin separator between the input and the bottom status line (DESIGN §2b keeps
    // the status line last). At or under the compact height, or when the footer (an approval, a panel)
    // leaves no room for the spare rows, they fold first ④ and today's tight layout stays: the
    // conversation keeps its minimum and the #38392 separator lock keeps its row.
    const breathingRoom = footerBreathingRoom({ rows, headerRows: header.length, footerRows: footer.length,
      compactHeight, bottomStatus: bottomStatusRows !== undefined });
    // The status line under the input stays with any panel open; only a screen too short for header · footer · input ·
    // status · one conversation row drops it (#38392 r2 ①, core/bottom-status.ts).
    // TUI-STATUS-3ROW: two status rows when they fit; a screen that cannot hold both keeps the work row (attention).
    const statusBlock = (shown: readonly string[]): string[] | null => shown.length > 0
      && keepBottomStatus({ rows, headerRows: header.length, footerRows: footer.length, statusRows: shown.length + (breathingRoom ? 1 : 0) })
      ? (breathingRoom ? [C.border('─'.repeat(chatColumns)), ...shown] : [...shown])
      : null;
    // Row 3 goes first when the screen is short of rows; then the seat row; the work row (attention) stays longest.
    const belowPrompt = bottomStatusRow !== undefined && bottomStatusRows
      ? (accountsRow ? statusBlock([...bottomStatusRows, accountsRow]) : null)
        ?? statusBlock(bottomStatusRows) ?? statusBlock(bottomStatusRows.slice(-1)) ?? []
      : [];
    if (breathingRoom) {
      footer.push('', '', C.dim('─'.repeat(chatColumns))); // ③ margin · ② blank · the separator over the input (the old rule stays, CEO r2)
    } else if (rows - header.length - footer.length - belowPrompt.length >= 3) {
      // Reserve a transcript row and a prompt row before adding this decoration.
      // Use the current chat width so resizing and an open sidetab stay aligned.
      footer.push(C.dim('─'.repeat(chatColumns)));
    }
    // Keep title, status and at least one log row visible on ordinary small terminals.
    const interviewCall = harnessAskUser.active();
    const interviewLines = interviewCall ? harnessAskUserComposerLines(interviewCall)
      .flatMap(line => wrapLogLines(line, chatColumns)) : [];
    const interviewRows = Math.min(interviewLines.length, Math.max(0, rows - header.length - footer.length - belowPrompt.length - 2));
    const visibleInterviewLines = harnessAskUser.viewport(interviewLines, interviewRows);
    const promptMaxRows = Math.max(1, Math.min(6, rows - header.length - footer.length - belowPrompt.length - visibleInterviewLines.length - 1)); // Source: #36682
    const prompt = composerViewport(input.editor, { columns: chatColumns, maxRows: promptMaxRows });
    const promptLines = [...visibleInterviewLines, ...prompt.lines];
    const promptCursorRow = visibleInterviewLines.length + prompt.cursorRow;
    // Keep submitted user text visible until the session transcript catches up.
    // TUI-LONG-PASTE-SPIN — the echo array is built once per (messages, echo) pair, never per frame: a fresh array
    // misses every history cache below and re-wraps the whole transcript each 250 ms tick.
    if (pendingEcho && pendingEchoSettled(messages, pendingEchoStart, pendingEcho.content)) pendingEcho = null;
    if (pendingEcho && (echoView?.messages !== messages || echoView.echo !== pendingEcho))
      echoView = { messages, echo: pendingEcho, view: [...messages, pendingEcho] };
    const visibleMessages = pendingEcho ? echoView!.view : messages;
    const basicChat = focus === 'input';
    let displayedMessages: readonly SerializedMessage[] = visibleMessages;
    if (basicChat) displayedMessages = publicHistoryView(visibleMessages, busy, runningTurnStartedAt, steerJoinMarks.length > 0);
    // NOTICE-FOLD-1LINE — mark the open mails of notice rows (display only); the same array while none is open.
    const openKey = [...expandedNoticeRows].sort().join('\u0000');
    if (openKey.includes('#')) {
      if (noticeOpenView?.from !== displayedMessages || noticeOpenView.key !== openKey)
        noticeOpenView = { from: displayedMessages, key: openKey, view: withNoticeOpenParts(displayedMessages, expandedNoticeRows) };
      displayedMessages = noticeOpenView.view;
    }
    // ELN-TUI-TYPING-LATENCY — only the log view shows agent lines; the chat view never pays the all-rows scan.
    const reconciledAgents = basicChat ? [] : reconcileAgentOutputStatuses(agents, messages, backgroundJobs.snapshot()?.tasks);
    const previewText = streamPreview?.assistantText
      ? nextAssistantPreviewText(streamPreview.text) : streamPreview?.text;
    // Keep a completed call until its corresponding saved result can render in detail.
    const shownToolRows = (rows: readonly ToolActivityRow[]) => basicChat ? rows : rows.filter((row) =>
      row.finishedAt === undefined || !hasDisplayableCompletedToolBlock(row.id, messageBlocks, visibleMessages));
    const liveToolRows = shownToolRows(visibleToolActivity);
    const streamingReply = busy && streamPreview?.sessionId === id && previewText
      && (!basicChat || streamPreview.assistantText);
    const agentLines = !basicChat ? [
      ...agentDisplayLines(reconciledAgents),
      ...reconciledAgents.map(agentDisplayLine),
      ...(backgroundJobs.taskLines?.() ?? []).map(safeStatusText),
    ] : [];
    // NEXT-TUI-TOOL-LOG-NOT-PINNED: tool rows and streamed text form one chronological flow.
    // TUI-STEER-ECHO-BELOW-LATEST-TOOL — in the chat view a joined person line sits in this flow at its join point.
    // TURN-PROGRESS-CAPSULE — in basicChat when not expanded (Ctrl+O), keep tool rows encapsulated inside the single status line (0 tool lines).
    const capsuleCollapsed = basicChat && !toolRunsExpanded;
    const hideTurnActivity = capsuleCollapsed && busy && chatTurnActive;
    const flowMarks = basicChat && busy ? steerJoinMarks : [];
    // PERSON-UTTERANCE-FOLD/COLOR — a joined person line draws like its saved row: banded, first lines then «… +N줄».
    const joinedPersonRows = (text: string): string[] => personUtteranceRows(text, chatColumns);
    const visibleFlowTools = capsuleCollapsed ? [] : liveToolRows;
    const displayActivity = withNodeLivenessToolRow(streamingReply
      ? [...agentLines, ...steerJoinedFlowLines(visibleFlowTools, toolTextOffsets, previewText!, flowMarks, (partRows, partOffsets, partText) =>
        interleavedTurnLines(partRows, partOffsets, partText, performance.now(), (chunk) => streamReplyLines(chunk, chatColumns), { expanded: toolRunsExpanded }), joinedPersonRows)]
      : [...steerJoinedFlowLines(visibleFlowTools, toolTextOffsets, '', flowMarks, (partRows) =>
        toolActivityLines(partRows, performance.now(), { expanded: toolRunsExpanded }), joinedPersonRows), ...agentLines,
        // TUI-MODEL-SWITCH-EASY: the capsule folds a running turn's progress; an idle slash command's output (/model · /help ·
        // /status · /provider list) is the answer to the person and stays visible (it vanished behind Ctrl+O since #41165).
        ...(hideTurnActivity && !nowPending ? [] : activity)],
    TOOL_RUNNING_GLYPH, livenessView, Date.now());
    // GRAPH-VIEW-TRIGGER: the live block sits under the turn's flow and above the working row, updated in place.
    if (busy && id === telemetrySessionId && graphViewShowsBlock(graphViewMode) && graphView.events.length > 0) {
      // 출처: 개정 4 «화면 높이 상한 넘으면 오래된 실행 블록부터 접음» — the chat area's upper half.
      const graphRows = Math.max(1, Math.floor(rows / 2));
      displayActivity.push(...graphViewTurnLines(graphView.events, chatColumns, graphRows, Date.now()));
    }
    // The footer hint already carries the liveness row in the hint modes; inline-only shows it under the block.
    const livenessRow = graphViewShowsHint(graphViewMode) ? undefined : nodeLivenessProgressRow(livenessView, chatColumns);
    if (livenessRow) displayActivity.push(livenessRow);
    // NEXT-TUI-WORKING-ROW / TURN-PROGRESS-CAPSULE: right under the streamed text, above the prompt — one status row while running.
    if (busy && id === telemetrySessionId) {
      const runningTool = runningToolLabel(liveToolRows);
      // TUI-STATUS-3ROW: the turn's tokens (↑in ↓out) ride on this row now, not on the bottom status.
      const phase = capsuleCollapsed
        ? { kind: 'capsule' as const, summary: turnCapsuleLabel, ...(turnStep ? { step: turnStep } : {}), fallbackDirect: turnDelegationFailed }
        : runningTool ? { kind: 'tool' as const, ...runningTool }
          : streamingReply ? { kind: 'responding' as const }
            : (streamedOutputChars ?? 0) > 0 ? { kind: 'responding' as const } : { kind: 'thinking' as const };
      displayActivity.push(progressRowLine({
        phase,
        elapsedMs: turnElapsedMs ?? 0, queued: queue.count,
        inputTokens: measuredUsage?.inputTokens, outputTokens: measuredUsage?.outputTokens,
        estimatedOutputTokens: (streamedOutputChars ?? 0) > 0 ? Math.ceil(streamedOutputChars! / 4) : undefined,
      }, chatColumns));
    }
    let inlineInsertions: Map<number, string[]> | undefined;
    // nextTuiPublicHistory keeps saved indexes, so a raw user-message index anchors the displayed row.
    // TUI-ANSWER-VANISH-ON-TOOLCALL — held pre-tool lines render above the tool rows of the same turn.
    const heldInsert = heldAnswerRows.get(id ?? '');
    const heldLines = heldInsert && displayedMessages[heldInsert.anchor]?.role === 'user'
      && displayedMessages[heldInsert.anchor]?.content === heldInsert.userContent
      ? streamReplyLines(heldInsert.text, chatColumns) : [];
    const settledEntries: [number, string[]][] = [];
    let heldInserted = false;
    for (const { anchor, userContent, rows, graph } of settledTurnTools.get(id ?? '') ?? []) {
      const shownRows = shownToolRows(rows);
      const toolLines = capsuleCollapsed
        ? (shownRows.length > 0 ? [settledCapsuleHintLine(chatColumns)] : [])
        : toolActivityLines(shownRows, performance.now(), { expanded: toolRunsExpanded });
      // A finished loop stays in the transcript as its folded line (a failed one keeps the failed node open).
      const graphLines = graph && graphViewShowsBlock(graphViewMode)
        ? graphViewTurnLines(graph, chatColumns, Number.POSITIVE_INFINITY, Date.now()) : [];
      const heldPrefix = anchor === heldInsert?.anchor ? heldLines.map((line) => nextTuiActivityRow(line, chatColumns)) : [];
      if (heldPrefix.length > 0) heldInserted = true;
      const lines = [...heldPrefix, ...toolLines, ...graphLines];
      // Compaction reloads and may re-index messages: attach only to the same user turn, never a neighbour.
      const anchored = displayedMessages[anchor];
      if (lines.length === 0 || anchored?.role !== 'user' || anchored.content !== userContent) continue;
      // Blank row before the answer, like after a user message; rows dim as in the live flow.
      settledEntries.push([anchor, [...heldPrefix, ...toolLines.map((line) => nextTuiActivityRow(line, chatColumns)), ...graphLines, '']]);
    }
    if (heldLines.length > 0 && heldInsert && !heldInserted) {
      const anchored = displayedMessages[heldInsert.anchor];
      if (anchored?.role === 'user' && anchored.content === heldInsert.userContent)
        settledEntries.push([heldInsert.anchor, [...heldLines.map((line) => nextTuiActivityRow(line, chatColumns)), '']]);
    }
    if (settledEntries.length > 0) {
      const key = settledEntries.map(([anchor, lines]) => anchor + '\u0000' + lines.join('\n')).join('\u0001');
      if (settledInline?.key !== key) settledInline = { key, map: new Map(settledEntries) };
      inlineInsertions = settledInline.map;
    }
    // Source: renderNextTuiLogFrame reserves one prompt row after header and footer.
    const firstScreen = nextFirstScreenLines({
      width: chatColumns,
      availableRows: Math.max(0, rows - header.length - footer.length - belowPrompt.length - promptLines.length),
      hasMessages: displayedMessages.length > 0,
      hasActivity: displayActivity.length > 0,
      hasNotices: notices.length > 0,
      hasDraft: input.editor.text.length > 0,
      busy,
      locale: detectLocale() === 'ko' ? 'ko' : 'en',
      // Shown at session start only: the first key press (welcomePending) takes it away for this session.
      ...(welcomePending ? { logo: { ...logoFacts, model: nextTuiShortStatus(compactStatusInput).model, cwd: displayCwd(process.cwd()).full } } : {}),
    });
    const frameInput = { messages: displayedMessages,
      turnEndMarkers: turnEndMarkers.get(id ?? '') ?? [], expandMarkers: !basicChat,
      messageBlocks: (basicChat ? [] : messageBlocks).map((block) => ({
      block, level: messageBlockLevels.get(block.id) ?? 0, rawText: messageBlockRawTexts.get(block.id),
      afterMessageIndex: messageBlockAfterMessageIndexes.get(block.id),
    })), columns: chatColumns, rows,
      header, footer, belowPrompt,
      promptLine: prompt.line, promptLines, notices: basicChat ? notices : [...notices, ...internalNotices], activity: [...publishApproval.session.lines(), ...firstScreen, ...displayActivity], scroll,
      inlineInsertions,
      // NOTICE-FOLD-1LINE — notice rows open by row id in both views; tool blocks only in the log view (as before).
      expandedToolIndexes: foldExpandedIndexes(displayedMessages, basicChat ? null : expandedToolBlocks, expandedNoticeRows) };
    lastFrameMessages = displayedMessages;
    // A degraded loop draws only the transcript tail (older rows become empty system rows · indexes kept).
    if (loopWatchdog.degraded()) frameInput.messages = degradedTail(displayedMessages);
    loopWatchdog.phase('render:history');
    const prepared = prepareHistory(frameInput);
    loopWatchdog.phase('render:paint');
    const paintFrame = (input: typeof frameInput) => compactMode
      ? renderNextTuiCompactFrame(input, prepared)
      : renderNextTuiEntryFrame(input, prepared);
    let frame = paintFrame(frameInput);
    // TUI-STICKY-SCROLLBACK: rows appended below a scrolled view keep the same top row on screen.
    const stickyLayout = `${id ?? ''}|${chatColumns}|${basicChat ? 'chat' : 'log'}|${compactMode ? 'compact' : 'full'}`;
    const historyRows = frame.historyRows ?? 0;
    const anchored = anchorStickyScroll(scroll, stickyMemo, historyRows, stickyLayout);
    if (anchored.delta !== 0 && anchored.scroll !== scroll) {
      scroll = anchored.scroll;
      frame = paintFrame({ ...frameInput, scroll });
    }
    ({ scroll, maxScroll, logWindow } = frame);
    stickyMemo = { historyRows, layout: stickyLayout, unseenRows: scroll > 0 ? anchored.unseenRows : 0 };
    const { lines, promptRow } = frame;
    lastFrameScreenLines = lines;
    // TUI-ANSWER-VANISH ⑤ — a chat row on the last screen that is gone from this one is logged with its cause.
    // A degraded loop skips this decoration (it renders rows of its own).
    if (!loopWatchdog.degraded()) try {
      loopWatchdog.phase('render:vanish');
      const reload = vanishReload;
      vanishReload = undefined;
      const { onScreen, evaluated } = chatRowsOnScreen({ saved: visibleMessages, displayed: displayedMessages, screenLines: frame.body,
        tail: 8, renderRow: (row) => {
          const hit = vanishRowLines.get(row);
          if (hit && hit.columns === chatColumns) return hit.lines;
          const rendered = logViewLines([row], chatColumns);
          vanishRowLines.set(row, { columns: chatColumns, lines: rendered });
          return rendered;
        } });
      observeVanish({ sessionId: id ?? undefined, saved: visibleMessages, displayed: displayedMessages, onScreen, evaluated,
        scroll, userScrolled: scroll > 0, busy, ...(reload ? { reload } : {}),
        ...(vanishTurnDoor !== undefined ? { turnDoor: vanishTurnDoor } : {}),
        ...(vanishTurnSource !== undefined ? { turnSource: vanishTurnSource } : {}) });
    } catch { /* observability is fail-open */ }
    // ⌨️ TUI-NEXT-KEYSTROKE-COST (OP #132091 PR-1): idle 프레임(팝업 없음·스크롤 0·입력 포커스)이면
    // 다음 idle 키를 위해 프롬프트 주변(앞/뒤 줄)을 저장한다 — 서명 재료는 fast 경로와 동일 튜플.
    if (!sidetabOpen && graphDetailColumns === 0 && scroll === 0 && focus === 'input'
      && !slashPicker && stopConfirmationSelection === null && !queuePanel && !providerPicker?.panel && !atFileInput.current?.panel
      && !activeShellApproval && !interviewCall && !sidetabAttachments?.hasModal()) {
      const bgSlow = backgroundJobs.snapshot();
      inputLineFastFrame = {
        idle: !busy && !streamPreview && !pendingEcho, geo: `${columns}│${rows}│${chatColumns}`, welcome: welcomePending,
        sig: inputLineFastSig(columns, rows, chatColumns, status, messages.length,
          notices.join('·'), internalNotices.join('·'), activity.join('·'), queue.count, queue.items.length,
          bgSlow?.running ?? -1, bgSlow?.pending ?? -1, welcomePending ? 1 : 0, `${executionModelBadge ?? ''}│${autopilotPins.join('·')}│${toolRunsExpanded ? 1 : 0}`),
        refs: { messages, agents, streamPreview: streamPreview ?? null, visibleToolActivity, healthSnapshot: healthSnapshot ?? null },
        at: performance.now(), promptMaxRows, promptLineCount: promptLines.length, promptRow,
        before: lines.slice(0, promptRow - 1), after: lines.slice(promptRow - 1 + promptLines.length),
      };
    }
    if (sidetabOpen && !sidetabRich && sidetabMode === 'list' && sidetabApi) {
      sidetabRows = sidetabApi.readVisibleSidetabRows(sidetabRows, sidetabSelected, sidetabWidth,
        Math.max(1, rows - 1), sidetabSectionOrder, sidetabSectionScroll ?? undefined);
    }
    sidetabSectionFrame = sidetabOpen && !sidetabRich && sidetabMode === 'list'
      ? formatSidetabSectionFrame(sidetabRows, sidetabSelected, sidetabWidth, Math.max(1, rows - 1), sidetabSectionOrder,
        sidetabSectionScroll ?? undefined)
      : null;
    const sidetabLines = sidetabOpen
      ? sidetabContextMenu
        ? [sidetabContextMenu.menu.title ?? '사이드탭',
          ...sidetabContextMenu.menu.items.filter((item) => item.kind === 'command')
            .map((item, index) => ` ${index + 1} ${item.label}`),
          ' Esc 닫기'].map((line) => fitLogLine(line, sidetabWidth))
        : sidetabRich && richView && richRender
        ? richRender(richView, sidetabWidth, Math.max(1, rows - 1), richView.nodes[richSelectedIndex]?.id)
        : sidetabRich ? [fitLogLine('원장 조회 불가 · g 목록', sidetabWidth)]
          : sidetabSectionFrame?.lines ?? sidetabApi!.formatSidetabLines(sidetabRows, sidetabSelected, sidetabWidth, Math.max(1, rows - 1), sidetabMode)
      : [];
    graphDetail.noteChatFrame(lines, chatColumns, sidetabOpen && !compactMode ? sidetabWidth + 1 : 0);
    const chatScreenLines = sidetabOpen && !compactMode
      ? Array.from({ length: Math.max(lines.length, sidetabLines.length) }, (_, index) =>
          `${sidetabLines[index] ?? ' '.repeat(sidetabWidth)}│${lines[index] ?? ''}`)
      : lines;
    const screenLines = graphDetail.compose(chatScreenLines, columns, rows);
    if (compactMode) {
      if (compactSourcesCache?.messages !== displayedMessages || compactSourcesCache.sources.length !== displayedMessages.length)
        compactSourcesCache = { messages: displayedMessages, sources: displayedMessages.map((message) => JSON.stringify(message)) };
      const sources = compactSourcesCache.sources;
      const geometry = compactGeometry;
      const boundaryKind = geometry && (compactReturnPending || geometry.columns !== columns || geometry.rows !== rows)
        ? 'resize' : geometry && geometry.chatColumns !== chatColumns ? 'layout' : null;
      let retainedStableCount = 0;
      if (geometry) {
        let retainedSources = 0;
        while (retainedSources < sources.length && sources[retainedSources] === geometry.sources[retainedSources]) retainedSources++;
        if (retainedSources === sources.length && retainedSources === geometry.sources.length) retainedStableCount = prepared.lines.length;
        else {
          const retainedInput = { ...frameInput, messages: displayedMessages.slice(0, retainedSources),
            messageBlocks: frameInput.messageBlocks.filter((block) => (block.afterMessageIndex ?? visibleMessages.length - 1) < retainedSources) };
          retainedStableCount = prepareRetainedHistory(retainedInput).lines.length;
        }
      }
      const decorate = sidetabOpen ? (visible: readonly string[]): readonly string[] =>
        Array.from({ length: rows }, (_, index) => `${sidetabLines[index] ?? ' '.repeat(sidetabWidth)}│${visible[index] ?? ''}`) : undefined;
      const cursorCol = prompt.cursorCol + (sidetabOpen ? sidetabWidth + 1 : 0);
      if (frame.scroll > 0) compactPainter.paintViewport(screenLines, cursorCol, rows, columns, promptRow + promptCursorRow, decorate);
      else {
        compactPainter.paint(screenLines, cursorCol, rows, columns,
          header.length + prepared.lines.length, promptRow + promptCursorRow, header.length, decorate,
          boundaryKind ? { kind: boundaryKind, chatColumns, retainedStableCount } : undefined,
          geometry ? retainedStableCount : undefined);
        // A scrolled paint is temporary. Apply its pending geometry only when
        // the stable painter resumes at the tail.
        compactGeometry = { columns, rows, chatColumns, sources };
        compactReturnPending = false;
        // ⌨️ TUI-NEXT-KEYSTROKE-COST (OP #132091 PR-1): compact 안정 칠 직후의 칠 인자를 같이 저장한다 —
        // 이 스코프에만 geometry·retainedStableCount 가 산다.
        if (inputLineFastFrame) inputLineFastFrame.compact = {
          rowsAbove: header.length + prepared.lines.length, headerLen: header.length,
          retained: geometry ? retainedStableCount : undefined,
        };
      }
      // Compact chat has overwritten rows owned by the full-screen cache.
      // Reopening the sidetab must repaint every row, including unchanged text.
      screenPaintCache.invalidate(rows);
    }
    else {
      paintScreen(screenLines, promptRow + promptCursorRow, prompt.cursorCol + (sidetabOpen ? sidetabWidth + 1 : 0), columns, rows);
    }
    if (sidetabAttachments?.hasModal() && !paintingCoordinatorFrame) {
      sidetabAttachments.refresh();
      screenPaintCache.invalidate(rows);
      if (compactMode) compactPainter.invalidateViewport();
    }
  };

  const ensureSidetabAttachments = async (): Promise<void> => {
    if (sidetabAttachments) return;
    const installer = await import('../agent-mission/tool-install.js') as unknown as {
      detectAgentCli?: (agent: 'codex' | 'claude') => Promise<{
        agent: 'codex' | 'claude'; installed: boolean; version: string | null;
        login: 'ready' | 'needed' | 'unknown'; message: string;
      }>;
    };
    sidetabAttachments = (await import('./sidetab/attach.js')).createSidetabAttachmentController({
      logEvent: (category, event, data) => debug.log(category, event, data),
      drawBase: () => {
        paintingCoordinatorFrame = true;
        try { render(); } finally { paintingCoordinatorFrame = false; }
      },
      termSize: () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
      setStatus: (message) => { status = safeStatusText(message); },
      ...(installer.detectAgentCli ? { detectAgentCli: installer.detectAgentCli } : {}),
      drawRemoteFrame: (frame) => {
        sidetabRemoteFrame = frame || null;
        render();
      },
    });
    const ports = (await import('./sidetab/workspace-input-ports.js')).createWorkspaceInputPorts({
      rows: () => sidetabRows,
      attachments: sidetabAttachments,
    });
    const workspaceInputModule = await import('./sidetab/workspace-input-controller.js');
    refreshWorkspaceInputRows = workspaceInputModule.refreshWorkspaceInputRows;
    workspaceInput = workspaceInputModule.createWorkspaceInputController(ports);
    workspaceBroadcast = (await import('./sidetab/workspace-broadcast.js')).createWorkspaceBroadcast({
      rows: () => sidetabRows,
      sendTerminal: ports.sendTerminal,
    });
  };

  const toggleSidetab = async (): Promise<void> => {
    if (!sidetabEnabled) {
      status = '사이드탭 off · /side on 으로 이 세션에서 켜기';
      return;
    }
    if (!sidetabOpen && !outerElsArmed) {
      // ELS-NESTING-RULE ③: a bare eln with a live els server puts els around this session (same session id, a pane).
      // Anything else — inside a pane, no server, a turn running, a failed hand-off — keeps the toggle below as it was.
      const handoff = await import('./els-handoff.js');
      const moved = await handoff.elnToggleHandoff({
        env: process.env, sessionId: id!, cwd: process.cwd(), busy, ...handoff.realToggleHandoffSeams(),
        armOuter: () => { outerElsArmed = true; return true; },
      });
      if (moved.kind === 'exit') { status = moved.message; handoffExit = true; injectKey(seatStopKey); return; }
      if ('message' in moved) status = moved.message;
    }
    if (!sidetabOpen && (process.stdout.columns || 0) < 34) {
      status = '사이드탭은 터미널 폭 34칸 이상에서 열 수 있습니다';
      return;
    }
    if (!sidetabApi) sidetabApi = await import('./sidetab/list.js');
    sidetabRows = sidetabApi.loadSidetabRows(getSidetabViewMode() === 'all', undefined, sidetabScope());
    const current = sidetabRows.findIndex((row) => row.sessionId === id);
    const next = sidetabApi.applySidetabKey({ open: sidetabOpen, selected: current >= 0 ? current : sidetabSelected }, 'toggle', sidetabRows.length);
    sidetabOpen = next.open;
    sidetabOpenBySession.set(id!, sidetabOpen);
    updateSessionMeta(id!, (meta) => { meta.uiState = { ...meta.uiState, sidetabOpen }; });
    sidetabSelected = next.selected;
    sidetabMode = 'list';
    if (sidetabOpen && sidetabRefreshTimer === null) {
      sidetabIdleGate.reset();
      void tickElsSidetab();
      if (process.env.ELANOUS_REMOTE_SIDETAB === '1') void refreshRemoteSidetabRows();
      sidetabRefreshTimer = setInterval(() => {
        if (!sidetabOpen || !sidetabApi) return;
        if (!sidetabIdleGate.shouldPoll(Date.now(), busy)) return;
        const changed = refreshSidetabRows();
        void tickElsSidetab();
        if (process.env.ELANOUS_REMOTE_SIDETAB === '1') void refreshRemoteSidetabRows();
        if (changed) render();
      }, 1000);
    } else if (!sidetabOpen && sidetabRefreshTimer !== null) {
      clearInterval(sidetabRefreshTimer);
      sidetabRefreshTimer = null;
      sidetabIdleGate.reset();
      stopElsFeed();
    }
  };

  const refreshSidetabRows = (): boolean => {
    if (sidetabApi) {
      const selectedId = sidetabRows[sidetabSelected]?.id;
      sidetabRows = [...sidetabApi.loadSidetabRows(getSidetabViewMode() === 'all', undefined, sidetabScope()), ...remoteSidetabRows, ...elsSidetabRows];
      const preservedIndex = selectedId ? sidetabRows.findIndex((row) => row.id === selectedId) : -1;
      sidetabSelected = preservedIndex >= 0
        ? preservedIndex
        : Math.min(sidetabSelected, Math.max(0, sidetabRows.length - 1));
      // A fresh selection never lands on an els tree header (ws / tab / host line, no pane address): it moves to the next row.
      const onElsHeader = (row: { kind: string; id: string } | undefined): boolean => row?.kind === 'els' && !row.id.startsWith('els:');
      if (preservedIndex < 0 && onElsHeader(sidetabRows[sidetabSelected])) {
        const next = sidetabRows.findIndex((row, index) => index > sidetabSelected && !onElsHeader(row));
        if (next >= 0) sidetabSelected = next;
      }
    }
    // Follow the row list. No local tab clears an automatic binding and returns.
    if (workspaceInput && refreshWorkspaceInputRows) refreshWorkspaceInputRows(workspaceInput);
    refreshRichView();
    const signature = JSON.stringify({
      selected: sidetabSelected,
      rows: sidetabRows,
      rich: richView ? { view: richView, selected: richSelectedIndex } : null,
    });
    return sidetabIdleGate.shouldRender(signature, busy);
  };
  const toggleWorkspaceRow = (row: { id: string; kind: string }): boolean => {
    if (sidetabViewMode !== 'workspaces' || row.kind !== 'workspace') return false;
    if (expandedWorkspaceIds.has(row.id)) expandedWorkspaceIds.delete(row.id);
    else expandedWorkspaceIds.add(row.id);
    refreshSidetabRows();
    return true;
  };

  const elsRowActions = async (): Promise<import('./sidetab/els-actions.js').ElsRowActionDeps> => {
    const { federation } = (await import('./sidetab/els-subscribe.js')).realElsFederation();
    return { do: (address, text, from) => federation.do(address, text, from), read: (address) => federation.read(address),
      from: process.env.ELANOUS_TRACK?.trim() || process.env.ELANOUS_SEAT?.trim() || 'sidetab' };
  };
  let elsSubscribeMod: typeof import('./sidetab/els-subscribe.js') | null = null;
  const loadElsSubscribe = async () => (elsSubscribeMod ??= await import('./sidetab/els-subscribe.js'));
  const stopElsFeed = (): void => { elsFeed?.stop(); elsFeed = null; };
  // One panel tick for the els section: follow the server's push (subscribe op); poll `ls` only when the push is not live
  // (no server / older server / dropped) or on the slow heartbeat for the federated part. A feed that cannot be built polls.
  const tickElsSidetab = async (): Promise<void> => {
    try {
      const subscribe = await loadElsSubscribe();
      if (!sidetabOpen) return;
      elsFeed ??= subscribe.realElsFeed(() => { void refreshElsSidetabRows().then(() => { if (sidetabOpen) render(); }); });
      if (!elsFeed.tick().poll) return;
    } catch { /* fall through to the plain poll */ }
    await refreshElsSidetabRows();
  };
  // The els server's spaces (ws/tab/pane, status words, ⇄host). Read-only: no server is started and none is stopped
  // when the panel closes; no answer means no rows.
  const refreshElsSidetabRows = async (): Promise<void> => {
    if (elsSidetabRefreshPending) return;
    elsSidetabRefreshPending = true;
    try {
      const subscribe = await loadElsSubscribe();
      const next = await subscribe.fetchElsSidetabRows(subscribe.realElsSubscribeDeps());
      if (JSON.stringify(next) !== JSON.stringify(elsSidetabRows)) {
        elsSidetabRows = next;
        refreshSidetabRows();
      }
    } catch { /* els is optional; the other sections remain. */ }
    finally { elsSidetabRefreshPending = false; }
  };
  const refreshRemoteSidetabRows = async (): Promise<void> => {
    if (remoteSidetabRefreshPending) return;
    remoteSidetabRefreshPending = true;
    try {
      const remote = await import('./sidetab/remote.js');
      const hosts = remote.configuredRemoteSidetabHosts();
      const results = await remote.fetchRegisteredRemoteSidetabRows(hosts);
      const next = new Map<string, import('./sidetab/list.js').SidetabRow>();
      for (const row of remoteSidetabRows) if (row.remoteHost) next.set(row.id, row);
      for (const result of results) {
        for (const [key, row] of next) if (row.remoteHost === result.host) next.delete(key);
        if (result.error) {
          const stale = remote.markRemoteHostUnavailable(remoteSidetabRows, result.host, result.error);
          for (const row of stale) if (row.remoteHost === result.host) next.set(row.id, row);
        } else {
          for (const row of result.rows) next.set(row.id, row);
        }
      }
      remoteSidetabRows = [...next.values()];
      refreshSidetabRows();
    } catch { /* Remote sidetab is opt-in; local rows remain available. */ }
    finally { remoteSidetabRefreshPending = false; }
  };
  const switchSidetabSession = async (requestedSessionId?: string, sourcePtyId?: string): Promise<void> => {
    const selected = sidetabRows[sidetabSelected];
    const targetId = requestedSessionId ?? (selected?.kind === 'tui' ? selected.sessionId : undefined);
    if (!targetId || targetId === id) return;
    if (sourcePtyId && !sidetabRows.some((row) => row.ptyId === sourcePtyId && row.sessionId === targetId)) {
      status = '세션 목록이 갱신되어 전환을 취소했습니다';
      return;
    }
    if (busy) {
      status = '응답 중에는 세션을 전환할 수 없습니다';
      return;
    }
    const target = loadSession(targetId);
    if (!target) {
      status = '세션을 읽을 수 없습니다 · 목록을 다시 열어 주세요';
      return;
    }
    saveMessageBlockSession();
    saveDisplaySnapshot('session-switch');
    id = targetId;
    setTuiForegroundSessionId(id);
    bindWakeupSession?.(id);
    restoreMessageBlockSession(targetId);
    lastFoldTargetKey = null;
    expandedNoticeRows.clear();
    session = target;
    messages = paintSessionRows(targetId, target.messages, 'session-switch');
    sidetabSectionOrder = normalizeSidetabSectionOrder(target.meta.uiState?.sidetabSectionOrder);
    sidetabSectionScroll = null;
    sidetabDragSource = null;
    sidetabDragOver = null;
    setActiveSessionId(targetId);
    updatePtyManifestSession(`tui:${process.pid}`, targetId);
    backgroundJobs.setSessionId(targetId);
    const statusSources = await import('../tui-client/local-chat-turn.js');
    observeSession(targetId, statusSources.onLocalChatBackgroundStatus, statusSources.onLocalChatSelfHealthStatus);
    goalContinue?.noteHumanTurn(); agentEvents.resume(); needsHuman.resumed(); clearBlockedNotices();
    lastResumeRows = null;
    expandedToolBlocks.clear();
    activity = [];
    agents = [];
    activeShellCalls.clear();
    resetScroll('session-switch');
    maxScroll = 0;
    status = '세션 전환됨 · Enter 전송 · Ctrl+Q 종료';
  };
  const focusSidetab = async (): Promise<void> => {
    sidetabEnabled = true;
    if (sidetabAttachments?.hasRemoteView()) sidetabAttachments.showMain();
    if (!sidetabOpen) await toggleSidetab();
    sidetabMode = 'list';
    sidetabFocused = true;
    status = '사이드탭 포커스 · g 그래프/자원 · 1–9 선택 · Esc 입력';
  };
  const returnToParent = (): void => {
    sidetabAttachments?.showMain();
    sidetabFocused = false;
    focus = 'input';
    status = '부모 채팅 · 입력 포커스';
  };
  const returnToInput = (): void => {
    sidetabFocused = false;
    focus = 'input';
    status = '입력 포커스';
  };
  const selectSidetabIndex = async (index: number): Promise<void> => {
    refreshSidetabRows();
    if (index < 0 || index >= sidetabRows.length) {
      status = `사이드탭 ${index + 1}번 항목 없음`;
      return;
    }
    sidetabSelected = index;
    sidetabSectionScroll = null;
    const selected = sidetabRows[index]!;
    if (toggleWorkspaceRow(selected)) render();
    else if (sidetabViewMode === 'workspaces') status = '워크스페이스 PTY 선택 · /side bind 로 결합 · Enter 로 attach';
    else if (selected.kind === 'tui') await switchSidetabSession(selected.sessionId, selected.ptyId);
    else {
      await ensureSidetabAttachments();
      sidetabAttachments?.select(selected);
    }
  };
  const sidetabRowById = (rowId: string): import('./sidetab/list.js').SidetabRow | undefined => {
    refreshSidetabRows();
    return sidetabRows.find((row) => row.id === rowId);
  };

  let restoreCliStderrSink: (() => void) | null = null;
  let restoreTuiStderrOwner: (() => void) | null = null;

  const refreshAtPicker = async (): Promise<void> => {
    // Keep filesystem picker code lazy; all query and dismissal state stays in the input branch.
    if (!atFileInput.current && !/(?:^|\s)@[\p{L}\p{N}_./~\\-]*$/u.test(input.editor.text.slice(0, input.editor.cursor))) return;
    if (!atFileInput.current) {
      atFileInput.current = (await import('./input/at-picker.js')).createAtPickerPanel(process.cwd());
      debug.log('tui.next', 'at-picker-module-loaded', { onDemand: true });
    }
    const nextStatus = await atFileInput.current.refresh(input.editor.text, input.editor.cursor);
    if (nextStatus) status = nextStatus;
    else if (status.startsWith('@ ')) status = 'Enter 전송 · Esc 취소 · Ctrl+Q 종료';
  };

  /** IMAGE-IN-STEER-FU — the attachments a steer line names: composer tokens (picker · paste · clipboard) and typed
   *  image paths, the same set a turn start attaches. The child reads the bytes into image parts of the next request. */
  const steerAttachmentsFor = (text: string): { path: string; token?: string }[] => {
    const out: { path: string; token?: string }[] = [...atAttachmentTokens].filter(([token]) => text.includes(token)).map(([token, path]) => ({ path, token }));
    for (const path of imagePathMentions(text, process.cwd())) if (!out.some((a) => a.path === path)) out.push({ path });
    return out;
  };

  /** Paste hook: an existing image path becomes an attachment token; false = keep the paste as text. */
  const attachPastedImagePath = async (pastedText: string): Promise<boolean> => {
    const result = await pasteImagePath(pastedText, { registry: clipboardAttachments });
    if (result.kind !== 'image') {
      if (result.reason !== 'not-a-path') debug.log('tui.paste', 'image-path-kept-as-text', { surface: 'next', reason: result.reason });
      return false;
    }
    atAttachmentTokens.set(result.token, result.attachment.sourcePath);
    input.setEditor(inlineEditorInsert(input.editor, `${result.token} `));
    input.clearHistory();
    await refreshVisibleContextAttachmentArea();
    status = 'Image attached · Enter send';
    debug.log('tui.paste', 'image-path-attached', { surface: 'next', format: result.format, reused: !result.isNew });
    return true;
  };

  /** @ picker keys — shared by the idle and the busy (turn running) composer. false = not handled. */
  const handleAtPickerKey = async (key: Key): Promise<boolean> => {
    const action = atFileInput.current?.handleKey(key, input.editor.text);
    if (!action) return false;
    if (action.kind === 'dismissed') status = 'File picker closed · Enter send';
    if (action.kind === 'descended') {
      input.setEditor({ text: action.text, cursor: action.cursor });
      await refreshAtPicker();
    }
    if (action.kind === 'selected') {
      const picked = action.accept(++atAttachmentOrdinal);
      input.setEditor({ text: picked.text, cursor: picked.cursor });
      atAttachmentTokens.set(picked.token, picked.absPath);
      await refreshVisibleContextAttachmentArea();
      status = picked.token.startsWith('[image ') ? 'Image attached · Enter send' : 'File attached · Enter send';
      debug.log('tui.next', 'at-picker-selected', { path: picked.absPath });
    }
    return true;
  };

  // HUMAN-INPUT-FIRST ③ ⑤ — the one «interrupt now» path: Ctrl+Enter / Alt+Enter / empty Enter (key) and the automatic
  // yield after `yieldAfterSeconds` behind an auto turn (yield). The draft ⊕ every waiting person chat line go as ONE urgent
  // steer: the model stream stops now, finished tool results stay, the person's words are the next model request.
  // No steer channel → the push-now probe (cut when safe). Returns what happened.
  const urgentPersonIds = new Set<string>();
  const interruptWithPersonLines = (draft: string, trigger: 'key' | 'yield'): 'sent' | 'push-now' | 'none' => {
    const draftSteerable = draft.length > 0 && isTurnTypeaheadSteerable(draft);
    const waiting = queue.items.filter((item) => item.kind === 'user' && item.mode === 'chat');
    if (!draftSteerable && waiting.length === 0) return 'none';
    if (pushNowCommitting()) {
      status = '지금 제출 중 · 응답 전환 뒤 입력 가능';
      return 'push-now';
    }
    const candidate = `steer-${++steerSerial}`;
    const draftFull = draftSteerable ? committedPersonText(draft) : '';
    const expandedDraft = draftFull.trim();
    const steerText = [...waiting.map((item) => item.text), ...(expandedDraft ? [expandedDraft] : [])].join('\n\n');
    const earlier = waiting.flatMap((item) => (item.steerId === undefined ? [] : [item.steerId]));
    if (earlier.length > 0) steerRetract.current?.(earlier);
    const sent = steerRequest.current?.(candidate, steerText, true, undefined, steerAttachmentsFor(steerText)) === true;
    for (const item of waiting) {
      try { queue.changeDelivery(item.id, sent ? 'steer' : 'queue', sent ? candidate : undefined); } catch { /* already left */ }
      if (sent) urgentPersonIds.add(item.id);
    }
    if (draftSteerable) {
      rememberPrompt(draft);
      resetScroll('submit');
      atFileInput.current?.close();
      const row = queue.enqueue(draftFull, sent ? candidate : undefined);
      if (sent) urgentPersonIds.add(row.id);
      input.setText('');
    }
    debug.log('tui.next', trigger === 'key' ? 'human-interrupt-steer' : 'auto-turn-yield-to-person',
      { lines: waiting.length + (draftSteerable ? 1 : 0), length: steerText.length, sent });
    try { emitTurnLife('turn-life:event-while-busy', { source: 'human', action: sent ? `interrupt-steer:${trigger}` : 'push-now' }); } catch { /* observability is fail-open */ }
    if (sent) {
      status = trigger === 'key'
        ? `⚡ 지금 끼어들기 · 사람 ${waiting.length + (draftSteerable ? 1 : 0)}줄 · 다음 도구 경계에서 합류`
        : `⚡ 사람 입력 먼저 · 자동 턴이 양보 · 다음 도구 경계에서 합류`;
      return 'sent';
    }
    if (!pushNowSnapshotPending) {
      const requestId = `push-${++pushNowRequestSerial}`;
      pushNowSnapshotPending = pushNowRequest.current?.(requestId) === true;
      pushNowRequestId = pushNowSnapshotPending ? requestId : null;
      pushNowPhase = pushNowSnapshotPending ? 'checking' : null;
      status = pushNowSnapshotPending ? '도구 실행 상태 확인 중 · 대기 입력 유지' : '도구 상태 확인 불가 · 대기 입력 유지';
    }
    return 'push-now';
  };

  const refreshSlashPicker = async (): Promise<void> => {
    const draft = input.editor.text;
    if (draft !== dismissedSlashDraft) dismissedSlashDraft = '';
    const modelArg = /^\/model ([^\n]*)$/u.exec(draft);
    if (modelArg && input.editor.cursor === draft.length && draft !== dismissedSlashDraft) {
      const { nextTuiModelArgCandidates } = await import('./slash/model.js');
      // First use detects sign-ins in the background; the rows repaint with their state when it lands.
      const candidates = nextTuiModelArgCandidates(modelArg[1]!, () => {
        if (/^\/model /u.test(input.editor.text)) void refreshSlashPicker().then(render, () => {});
      });
      slashPicker = candidates.length ? { query: draft.slice(1), candidates, selected: 0, kind: 'model-arg' } : null;
      slashNavigated = false;
      if (candidates.length) status = '슬래시 명령 · ↑↓ 선택 · Tab 완성 · Esc 닫기';
      return;
    }
    if (input.editor.cursor !== draft.length || !/^\/[\w-]*$/.test(draft) || draft === dismissedSlashDraft) {
      slashPicker = null;
      if (status.startsWith('슬래시 명령')) status = 'Enter 전송 · Esc 취소 · Ctrl+Q 종료';
      return;
    }
    const registry = await loadNextTuiRouteRegistry();
    const candidates = nextSlashCandidates(draft, registry.NEXT_TUI_ROUTE_REGISTRY,
      registry.NEXT_TUI_INPUT_CONTEXT, registry.resolveNextTuiRoute)
      .map(({ text, description }) => ({ value: text, description }));
    slashPicker = candidates.length ? { query: draft.slice(1), candidates, selected: 0 } : null;
    slashNavigated = false;
    if (candidates.length) status = '슬래시 명령 · ↑↓ 선택 · Tab 완성 · Esc 닫기';
  };

  /** Every busy path ends here: the door learns the turn is over, then the queue moves or returns to the prompt. */
  const settle = (turn?: NextTuiSettledTurn): void => {
    // A path that ends without onSettled (never started) is «no answer»: a pending mail turn wakes again, never marked seen
    // by a later turn. After onSettled already reported, this is a no-op.
    wakeup?.noteTurnFinished(false);
    seatMailWatcher.noteTurnFinished(false);
    wakeup?.gate.noteTurnSettled();
    try { seatPlan?.absorb(); } catch { /* mail absorption never blocks a turn end */ }
    const noticePending = heldNotices.length > 0 || noticesInFlight > 0;
    const result = queue.settle(input.editor.text, turn, noticePending);
    // Held and importing notices live outside the queue and may be its only pending work.
    // Only the notice case moves the reason out of the queue: resubmit reasons stay queued for deliver() at the idle boundary,
    // so a later item's cancel leave() cannot strand them in entry scope and leak `reason:esc` into an unrelated turn.
    if (noticePending) {
      const reason = queue.takeResumeReason();
      if (reason !== undefined) interruptContextFor ??= reason;
    }
    if (result.kind === 'restore-original') {
      const draft = input.editor.text;
      input.setText(draft ? `${result.text}\n${draft}` : result.text);
      input.clearHistory();
      if (!turnStallHandled) status = 'Response cancelled · sent text restored to the prompt · Enter to send';
      debug.log('tui.next', 'cancel-restore-original', { chars: result.text.length });
    } else if (result.kind === 'resubmit') {
      if (queuePanel) {
        // ELN-QUEUE-PANEL-CTRLC-RACE (2026-11-18): the queue panel is open, so the person is managing the queue.
        // Ctrl+C stops the turn and the items stay in the panel — the auto-drain must not race them (its synthetic
        // Enter would read as a panel action) and the stopped state stays on screen.
        status = `응답 중단됨 · 큐 ${result.count}건은 패널에 남음`;
        debug.log('tui.next', 'queue-resubmit-held-by-panel', { count: result.count });
      } else if (editingQueuedItem) {
        status = 'Editing queued item · drain held until Enter';
        debug.log('tui.next', 'queue-drain-held-by-edit', { editingId: editingQueuedItem.id, count: result.count, cause: 'resubmit' });
      } else {
        status = `응답 취소됨 · 대기 ${result.count}건 다음 턴으로 자동 제출`;
        debug.log('tui.next', 'queue-resubmit-after-interrupt', { count: result.count });
        injectKey(queueWake);
      }
    } else if (result.kind === 'wake') {
      if (editingQueuedItem) {
        status = 'Editing queued item · drain held until Enter';
        debug.log('tui.next', 'queue-drain-held-by-edit', { editingId: editingQueuedItem.id, count: queue.count, cause: 'turn-complete' });
      } else injectKey(queueWake);
    } else if (editingQueuedItem) {
      debug.log('tui.next', 'queue-drain-held-by-edit', { editingId: editingQueuedItem.id, count: queue.count, cause: 'turn-complete' });
    }
  };

  /** CAPSULE-C2: one notice through the door — kept (not opened) if a person takes the door during the import. */
  const dispatchNoticeThroughDoor = (notice: (typeof heldNotices)[number],
    reservation: import('../turn-capsule/contract.js').DoorReservation,
    bundled?: readonly (typeof heldNotices)[number][]): void => {
    noticesInFlight++;
    try {
      void dispatchQueuedExternalEventOne({
        notice,
        ...(bundled === undefined ? {} : { bundled }),
        onSeatMail: (oneId, oneText) => { seatPlanLink?.noticeDispatched(oneId, oneText); },
        injectKey: () => injectKey(queueWake),
        keepOpen: (one) => { pendingNoticeTurn = one; },
        // OP #122919 / JUD holds #122913 + #123230 — the intake ack rides the REAL turn acceptance
        // (startChatTurn taken), never the drain-time dequeue that handed this notice out, and never
        // a silent refusal: accepted → the honest 👀 moment; a throwing or REFUSED start → failed →
        // refusal (no 👀 for a no-op). The binding lives in startChatTurnWithIntakeAck (tested there).
        startChatTurn: startChatTurnWithIntakeAck({
          startChatTurn,
          notifyTurnIntake,
          acceptedTurn: () => id && activeTurnRunId ? { sessionId: id, turnRunId: activeTurnRunId } : undefined,
          noticeId: notice.id,
          render,
        }),
        log: (event, fields) => { debug.log('tui.next', event, fields); },
        held: () => entryDoor?.door.holds(reservation) === true,
        onSuperseded: () => { heldNotices.unshift(notice); },
        onNotInjected: () => {
          const followers = bundled?.slice(1) ?? [];
          if (followers.length > 0) heldNotices.unshift(...followers);
          if (followers.length > 0 || heldNotices.length > 0) injectKey(queueWake);
        },
        afterDispatch: () => { entryDoor?.releaseIfUnstarted(reservation); },
      }).finally(() => { noticesInFlight--; });
    } catch (error) {
      noticesInFlight--;
      throw error;
    }
  };

  /** O2: the door holds a reservation and nothing is queued — open one late wakeup from the bus (never twice). */
  const openLateWakeup = (): boolean => {
    const consumer = wakeupBusConsumer;
    const scheduler = wakeup?.scheduler;
    if (!consumer || !scheduler) return false;
    const result = openLateWakeupTurn({
      consumer,
      start: (event) => {
        turnStartLabel = { door: 'internal', text: event.text, source: 'scheduled', itemId: event.id, eventId: event.id };
        // JUD-B should (#38905): a start that throws must not leave this label for a later human turn with the same text.
        try { startChatTurn(event.text, continueBanner('scheduled'), { kind: 'system', origin: 'scheduled' }); }
        catch (error) { turnStartLabel = null; throw error; }
      },
      running: () => busy,
      cancel: (wakeupId) => scheduler.cancel(wakeupId),
      abort: () => { turnAbort?.abort(); },
      track: (eventId) => { wakeupBusTurn = eventId; },
      log: (event, data) => { try { emitTurnLife(`turn-life:${event}`, data); } catch { /* observability is fail-open */ } },
    });
    return result === 'opened' || result === 'cancel-refused';
  };

  /**
   * QUEUE-FINISH-FIRST — run the seat's own continuation at this idle boundary (goal-continue, else the OP requirement
   * continuation). It opens through {@link startContinuationTurn}; if nothing opens, the door is knocked again and the
   * leaf releases the held mail (continuation-not-started).
   */
  // SEAT-QUEUE-PRIORITY-LANES — every logical mail (a request inside a five-mail slot is visible to the P1 rule, and the
  // held ids the bundle keeps are the same ids drainNotices walks), not only the physical slot heads.
  const queuedForFinishFirst = () => (queue.logicalItems ?? queue.items).filter((item) => item.status === 'queued');
  /**
   * QUEUE-FINISH-FIRST — every continuation (goal · requirement) opens here: while mail is held the turn carries
   * (A) the held-mail headline block (peek — every held mail is seen within one turn, bodies deferred) and
   * (B) related mail (a reply to what the work waits on · the seat's own child result) in full, taken off the queue.
   */
  const startContinuationTurn = (text: string, opts: StartTurnIfIdleOptions): StartTurnIfIdleResult => {
    // SEAT-GOAL-CONTINUE-SWITCH — a seat whose policy is off opens no goal-continue turn of its own. The drive of an autopilot a
    // person switched on explicitly (`/autopilot on` · 대표) is that person's request and still runs.
    if (opts.origin === 'goal-continue' && !seatGoalContinueEnabled(seatQuietPolicy(), seatQuietSeat)
      && !(opts.reason === 'autopilot drive' && autopilot?.isActive() === true)) {
      debug.log('seat.quiet', 'goal-continue-off', { seat: seatQuietSeat, reason: opts.reason ?? null });
      return { opened: false, reason: 'Disabled', detail: 'seat goal-continue off (seat-quiet.yaml)' };
    }
    const opened = openContinuationTurn({
      text, opts, queued: queuedForFinishFirst(), finishFirst,
      startTurnIfIdle: (turnText, turnOpts) => wakeup!.gate.startTurnIfIdle(turnText, turnOpts),
      takeNotices: (ids) => queue.takeNotices(ids),
      log: (event, data) => { debug.log('tui.queue', event, data); },
    });
    return opened.opened ? { opened: true, turnId: opened.turnId } : opened;
  };
  /** QUEUE-FINISH-FIRST — `mail-reply:<id>` waits this seat armed (msg wait-for) — a reply to one joins the work. Fail-soft. */
  const armedMailReplyWaits = async (): Promise<number[]> => {
    try {
      const seat = detectSeat(process.cwd())?.seat ?? null;
      if (!seat) return [];
      const [{ listWakers }, { mailReplyId }] = await Promise.all([import('../msg/self-timer-watch.js'), import('../op-requirements/turn-end.js')]);
      return listWakers(seat).filter((w) => w.status === 'armed').flatMap((w) => mailReplyId(w.condition));
    } catch { return []; }
  };
  /**
   * QUEUE-P1-3MIN — the work a P1 paused resumes with one continuation (front of the line). Busy or refused → a few
   * short retries; the idle door's «continue» verdict also calls this first.
   */
  const resumePausedWork = (attempt = 0): boolean => {
    if (!finishFirst.resumePending()) return false;
    const retry = (): void => {
      if (attempt >= 6) return;
      const timer = setTimeout(() => { resumePausedWork(attempt + 1); }, 100 * 2 ** attempt);
      (timer as { unref?: () => void }).unref?.();
    };
    if (busy || !wakeup) { retry(); return false; }
    const result = startContinuationTurn(RESUME_PAUSED_WORK_PROMPT, { origin: 'goal-continue', reason: 'resume paused work' });
    if (result.opened) { finishFirst.noteResumed(result.turnId); return true; }
    retry();
    return false;
  };
  const runContinuationFirst = (): void => {
    if (resumePausedWork()) return;
    const knockAgain = (): void => { finishFirst.noteContinuationTried(); injectKey(queueWake); };
    let opened = false;
    try { opened = goalContinue?.isArmed() === true && goalContinue.check().opened; } catch { opened = false; }
    if (opened) return;
    const seat = detectSeat(process.cwd())?.seat ?? null;
    if (!isOpFaceSeat(seat) || !wakeup) { knockAgain(); return; }
    void import('../op-requirements/turn-end.js')
      .then(({ runRequirementTurnEnd }) => runRequirementTurnEnd({ seat, humanTurn: null, startTurnIfIdle: startContinuationTurn,
        notify: (line) => { pushNotice(line); render(); } }))
      .then((req) => { if (!req.opened) knockAgain(); })
      .catch((error) => { debug.log('op.requirements', 'continue-first-failed', { error: String(error).slice(0, 200) }); knockAgain(); });
  };

  // ── SESSION-AUTOPILOT (CEO 11-24) ─────────────────────────────────────────────────────────────────────────────
  // 관측 = debug.log('autopilot', on|off|pause|resume|stop|armed|release-goal-cleared|decided) · 인지 = controller.turnEnded ·
  // 수복 = arm a wake through the ScheduleWakeup scheduler (the same door as the model's own wakes) · human = pause.
  let autopilotTick: ReturnType<typeof setInterval> | null = null;
  let handPullProbeStop: (() => Promise<void>) | null = null;
  // MAIL-ANTI-FLOOD F·G — the diverted-ledger feed (self-wakes · coach notes · folded digest · turn stamps).
  let divertedFeed: SelfWakeCoachFeed | null = null;
  let divertedFeedTick: ReturnType<typeof setInterval> | null = null;
  const refreshAutopilotChip = (): void => {
    const next = autopilot ? autopilot.statusText() : seatDrive.chip;
    const pinsChanged = composePinBlock();
    if (next !== autopilotChip || pinsChanged) { autopilotChip = next; render(); }
  };
  // AUTOPILOT-DYNAMIC-GOAL-FEED — only a crown-directive mail opens a first-class goal; every other mail is ignored here.
  noteAutopilotMailImpl = (arrivals) => {
    if (!autopilot || !arrivals?.length) return;
    try {
      const changed = autopilot.observeMail(arrivals.map((a) => ({ msgId: a.msgId, crownDirective: a.crownDirective ?? null, text: a.text,
        ...(a.body !== undefined ? { body: a.body } : {}), ...(a.sender ? { sender: a.sender } : {}),
        ...(typeof a.replyTo === 'number' ? { replyTo: a.replyTo } : {}), ...(a.refs?.length ? { refs: a.refs } : {}),
        ...(a.doneWhen ? { doneWhen: a.doneWhen } : {}), ...(a.deadlineAt ? { deadlineAt: a.deadlineAt } : {}), ...(a.createdAt ? { createdAt: a.createdAt } : {}),
        ...(a.goal ? { goal: a.goal } : {}), ...(a.expiresAt ? { expiresAt: a.expiresAt } : {}),
        ...(typeof a.supersedes === 'number' ? { supersedes: a.supersedes } : {}) })));
      // AUTOPILOT-GOAL-CLEARING — «cleared by mail» / «reply for a parked goal» lines go to the model as one notice each.
      for (const line of autopilot.takeNudges()) queueAutopilotLine(line, 'self-pull');
      if (changed) {
        // The chip must redraw now, not at the next keystroke: repaint unconditionally, then once more after the
        // arrival's own queue/turn work has settled this tick (a paint in between would otherwise win).
        autopilotChip = autopilot.statusText();
        render();
        setImmediate(() => { try { refreshAutopilotChip(); render(); } catch { /* fail-open */ } });
      }
    }
    catch (error) { debug.log('autopilot', 'observe-mail-failed', { error: String(error).slice(0, 200) }); }
  };
  const noteAutopilotHuman = (): void => {
    if (!autopilot) return;
    // A submitted line never pauses autopilot (only an explicit hold does) — noteHuman only logs keystroke-ignored.
    // AUTOPILOT-HUMAN-GOAL — whether the line is a goal is the model's call (autopilot_set goal + done_criterion).
    try { autopilot.noteHuman(); refreshAutopilotChip(); } catch { /* fail-open */ }
  };
  /** AUTOPILOT-HUMAN-GOAL — queue one autopilot line (agent re-feed · «초안부터» nudge) and knock the idle door. */
  const queueAutopilotLine = (text: string | null | undefined, door: 'capsule-done' | 'self-pull'): void => {
    if (!text) return;
    queue.enqueueNotice(text, 'work-pull', { occurredAt: Date.now() });
    idleWakeDoor.knock(door);
    render();
  };
  /** Arm one wake when autopilot is active and nothing is scheduled. Returns true when one was armed. */
  const armAutopilotWake = (why: string, plan?: { delayMs: number; reason: string }): boolean => {
    const scheduler = wakeup?.scheduler;
    if (!autopilot || !scheduler || !autopilot.isActive()) return false;
    if (scheduler.list().length > 0) return false;
    const delayMs = plan?.delayMs ?? 30 * 60_000;
    const result = scheduler.schedule({ delaySeconds: Math.round(delayMs / 1000), reason: plan?.reason ?? `🚗 자율주행: 목표를 향해 이어서 진행${autopilot.state().goal ? ` — ${autopilot.state().goal}` : ''}` });
    if (result.ok) autopilot.noteArmed(result.entry.id, result.entry.dueAt);
    else debug.log('autopilot', 'arm-failed', { why, error: result.error });
    refreshAutopilotChip();
    return result.ok;
  };
  /**
   * AUTOPILOT-GOAL-DRIVE — open the drive continuation once the turn has released (busy drops after settle). Busy · a
   * person typing · pacing → a few bounded retries (pacing waits until its own retryAt); a person's line always wins.
   */
  let driveTurnPending = false;
  // GOAL-BLOCK-NOT-HUMAN ⊕ HAND-PULL-ON-BLOCK — the internal-turn door for a hand whose cell waits (no autopilot needed).
  let handBlockPullAt: number | undefined = carriedCaps.handBlockPullAt;
  const openHandBlockPull = (prompt: string, attempt = 0): void => {
    const retry = (inMs: number): void => {
      if (attempt >= 12) { debug.log('tui.goal-continue', 'hand-block-pull-not-opened', { attempts: attempt + 1 }); return; }
      const timer = setTimeout(() => { openHandBlockPull(prompt, attempt + 1); }, Math.min(inMs, 60_000));
      (timer as { unref?: () => void }).unref?.();
    };
    if (busy) { retry(Math.min(5_000, 100 * 2 ** attempt)); return; }
    if (personQueuedCount(queuedForFinishFirst()) > 0) { debug.log('tui.goal-continue', 'hand-block-pull-yield-person', {}); return; }
    const result = startContinuationTurn(prompt, { origin: 'goal-continue', reason: 'hand block-pull', ownLimit: true });
    if (result.opened) { debug.log('tui.goal-continue', 'hand-block-pull-opened', { turnId: result.turnId, attempt }); return; }
    debug.log('tui.goal-continue', 'hand-block-pull-refused', { reason: result.reason, attempt });
    if (result.reason === 'Cap' && result.retryAt === undefined) return;
    retry(result.reason === 'Cap' && result.retryAt !== undefined ? Math.max(50, result.retryAt - Date.now()) : Math.min(5_000, 500 * 2 ** attempt));
  };
  const handBlockPullDeps = (): { handSeat?: boolean; onHandCellWait?: (stop: import('../seat/hand-block-pull.js').HandPlanStop, progressed: boolean) => void } => {
    try {
      const seat = detectSeat(process.cwd())?.seat ?? null;
      const { seatRole } = require('../seat/seat-role.js') as typeof import('../seat/seat-role.js');
      if (!seat || seatRole(seat) !== 'hand') return {};
      return {
        handSeat: true,
        onHandCellWait: (stop, progressed) => {
          const hbp = require('../seat/hand-block-pull.js') as typeof import('../seat/hand-block-pull.js');
          let cells: string[] = [];
          try {
            const pullModule = require('./seat-work-pull.js') as typeof import('./seat-work-pull.js');
            cells = pullModule.checklistCells().filter((c) => (c.owner ?? '').split('/')[0]!.trim().toUpperCase() === seat.toUpperCase() && c.status === 'yellow').map((c) => c.id);
          } catch { cells = []; }
          const now = Date.now();
          const verdict = hbp.decideHandBlockPull({ hand: true, stop, progressed, ...(handBlockPullAt !== undefined ? { lastAt: handBlockPullAt } : {}), now, cells });
          debug.log('tui.goal-continue', 'hand-block-pull', { act: verdict.act, ...(verdict.act ? {} : { reason: verdict.reason }), kind: stop.kind, cells: cells.length });
          if (!verdict.act) return;
          handBlockPullAt = now;
          const timer = setTimeout(() => { openHandBlockPull(verdict.prompt); }, 50);
          (timer as { unref?: () => void }).unref?.();
        },
      };
    } catch { return {}; }
  };
  // OP-NEXT-BEST-ACTION (idle half): OP's idle drive opens with the planner's «NEXT ACTION (do it)» block (other seats: unchanged).
  const withOpIdleNextAction = async (prompt: string): Promise<string> => {
    try {
      const { idleNextActionPrefix } = await import('../loops/op-idle-next-action.js');
      const pre = await idleNextActionPrefix(detectSeat(process.cwd())?.seat ?? null);
      return pre ? `${pre}\n\n${prompt}` : prompt;
    } catch { return prompt; }
  };
  const openAutopilotDrive = (prompt: string, attempt = 0): void => {
    const retry = (inMs: number): void => {
      if (attempt >= 12) { debug.log('autopilot', 'drive-not-opened', { attempts: attempt + 1 }); return; }
      const timer = setTimeout(() => { openAutopilotDrive(prompt, attempt + 1); }, Math.min(inMs, 60_000));
      (timer as { unref?: () => void }).unref?.();
    };
    if (!wakeup || !autopilot?.isActive()) return;
    if (busy) { retry(Math.min(5_000, 100 * 2 ** attempt)); return; }
    if (personQueuedCount(queuedForFinishFirst()) > 0) { debug.log('autopilot', 'drive-yield-person', {}); return; }
    const result = startContinuationTurn(prompt, { origin: 'goal-continue', reason: 'autopilot drive', ownLimit: true });
    if (result.opened) {
      driveTurnPending = true;
      // GOAL-DRIVE-NARROW ② — the tool loop of this turn gets the continuation side-effect budget (≤5 outward · no repeat).
      try { (require('../llm/seat-action-stationarity.js') as typeof import('../llm/seat-action-stationarity.js')).armDriveContinuation(); } catch { /* fail-open */ }
      debug.log('autopilot', 'drive-opened', { turnId: result.turnId, attempt });
      return;
    }
    debug.log('autopilot', 'drive-refused', { reason: result.reason, detail: result.detail ?? null, attempt });
    if (result.reason === 'Cap' && result.retryAt === undefined) return;
    retry(result.reason === 'Cap' && result.retryAt !== undefined ? Math.max(50, result.retryAt - Date.now()) : Math.min(5_000, 500 * 2 ** attempt));
  };
  // OP-STRUCTURAL item 1 (CEO 11-26 21:5x) — after an OP pulse/idle turn the engine checks the turn's outcome in its own
  // `eln pulse enforce` process (detached: a land tick never blocks the TUI). A turn that changed no state → pending
  // machine actions run now, pending OP actions lead the next plan as FORCED, the turn is a no-op in the retro.
  const opTurnEndEnforce = (end: { from: unknown; fingerprint: string; startedAt?: number }): void => {
    try {
      if (end.startedAt === undefined || !isOpFaceSeat(detectSeat(process.cwd())?.seat)) return;
      const origin = (end.from as { kind?: string; origin?: string } | undefined)?.kind === 'system' ? (end.from as { origin?: string }).origin : undefined;
      if (origin !== 'pulse' && origin !== 'goal-continue') return;
      const { promiseOnly } = require('../loops/op-turn-enforce.js') as typeof import('../loops/op-turn-enforce.js');
      const { spawnElanous } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
      const promise = promiseOnly(end.fingerprint);
      const child = spawnElanous(['pulse', 'enforce', '--since', new Date(end.startedAt).toISOString(), '--origin', origin, ...(promise ? ['--promise'] : [])],
        { executable: 'eln', stdio: 'ignore', detached: true });
      child.once('error', () => {});
      child.unref();
      debug.log('autopilot', 'op-turn-enforce', { origin, promise });
    } catch (error) { debug.log('autopilot', 'op-turn-enforce-failed', { error: String(error).slice(0, 200) }); }
  };
  const autopilotTurnEnded = (end: { from: import('../session/index.js').MessageSource | undefined; failed: boolean; failureSig?: string; fingerprint: string; openWork: boolean; continuationOpened: boolean; stateChanged: boolean;
    tokens?: number; toolSigs?: readonly string[]; waitingOn?: number; modelWakeInMs?: number; startedAt?: number }): void => {
    opTurnEndEnforce(end);
    if (!autopilot) return;
    try {
      const scheduled = wakeup?.scheduler.list() ?? [];
      // Self-initiated = autopilot's own armed wake fired (scheduled origin · its wake id left the scheduler), or the
      // drive continuation autopilot opened itself. Mail · notice · person · retro turns are external events: never
      // counted as autopilot volume.
      const ownWake = autopilot.ownWakeId();
      const driveTurn = driveTurnPending && end.from?.kind === 'system' && end.from.origin === 'goal-continue';
      driveTurnPending = false;
      const selfInitiated = driveTurn || (end.from?.kind === 'system' && end.from.origin === 'scheduled' && ownWake !== undefined && !scheduled.some((entry) => entry.id === ownWake));
      const verdict = autopilot.turnEnded({ selfInitiated, fingerprint: end.fingerprint, failed: end.failed,
        ...(end.failureSig !== undefined ? { failureSig: end.failureSig } : {}), openWork: end.openWork, rhythmActive: autopilotRhythm,
        // CODEX-OWNER-SELF-REFRESH — a fixed auth failure text is a structured class: repeats go to GUARDIAN as a repair.
        ...(() => { const kind = end.failed ? authFailureKindOf(end.failureSig) : undefined; return kind ? { failureKind: kind } : {}; })(),
        backgroundRunning: (() => { const bg = backgroundJobs.snapshot(); return bg ? bg.running + bg.pending : 0; })(), stateChanged: end.stateChanged,
        ...(end.tokens !== undefined ? { tokens: end.tokens } : {}), ...(end.toolSigs ? { toolSigs: end.toolSigs } : {}), ...(end.waitingOn !== undefined ? { waitingOn: end.waitingOn } : {}),
        // AUTOPILOT-GOAL-DRIVE — structured facts: a person's queued line · an open needs-human block · the model's own wake.
        personQueued: personQueuedCount(queuedForFinishFirst()), needsHuman: needsHuman.activeBlockId() !== null,
        ...(end.modelWakeInMs !== undefined ? { modelWakeInMs: end.modelWakeInMs } : {}),
        ...(scheduled.length > 0 ? { scheduledWakeAt: scheduled[0]!.dueAt } : end.continuationOpened ? { scheduledWakeAt: Date.now() } : {}) });
      if (verdict.arm) armAutopilotWake('turn-end', verdict.arm);
      // A continuation already opened at this turn end (goal-continue · requirement) is the drive — never two.
      if (verdict.drive && !end.continuationOpened && !(handBlockPullAt !== undefined && Date.now() - handBlockPullAt < 5_000)) { const prompt = verdict.drive; const timer = setTimeout(() => { void withOpIdleNextAction(prompt).then((p) => { openAutopilotDrive(p); }); }, 50); (timer as { unref?: () => void }).unref?.(); }
      queueAutopilotLine(verdict.nudge, 'self-pull');
      for (const line of autopilot.takeNudges()) queueAutopilotLine(line, 'self-pull');
      refreshAutopilotChip();
    } catch (error) { debug.log('autopilot', 'turn-end-failed', { error: String(error).slice(0, 200) }); }
  };
  const startAutopilot = async (): Promise<void> => {
    // SEAT-TUI-SINGLETON-PASSIVE — the autopilot state file is per folder: a passive tab must not read or drive the owner's goal.
    if (seatDrive.passive) { debug.log('autopilot', 'passive-skip', { seat: seatDrive.seat }); refreshAutopilotChip(); return; }
    try {
      const [ap, { isCoordinatorSeat }, { join }, { homedir }, { existsSync, appendFileSync }] = await Promise.all([
        import('../session-autopilot/autopilot.js'), import('../seat/seat-role.js'), import('node:path'), import('node:os'), import('node:fs')]);
      if (tuiClosed) return;
      const seat = detectSeat(process.cwd())?.seat ?? null;
      // HAND-PULL-FIRST (CEO 11-25 17:1x) — a hand seat whose cell closed (or that has none) pulls `eln work next` itself.
      // Guard: only when the installed `eln work next --help` succeeds (#40096) — probed at most every 10 min; cells cached 60 s.
      const handPull = seat && !isCoordinatorSeat(seat) ? (() => {
        // The probe runs in the background (never on the turn-end path): until it answers, no hand pull.
        let probe: { at: number; ok: boolean } | null = null;
        let probing = false;
        let activeChild: import('node:child_process').ChildProcess | null = null;
        handPullProbeStop = async () => {
          const pending = activeChild;
          if (!pending || pending.exitCode !== null || pending.signalCode !== null) return;
          await new Promise<void>((resolve) => {
            const done = (): void => { clearTimeout(timer); resolve(); };
            // Bound TUI exit wait if the killed hand-pull probe child never emits exit/error.
            const timer = setTimeout(done, 5_000);
            pending.once('exit', done);
            pending.once('error', done);
            try { pending.kill('SIGKILL'); } catch { done(); }
          });
        };
        const refreshProbe = (now: number): void => {
          if (tuiClosed || probing || (probe && now - probe.at <= 10 * 60_000)) return;
          probing = true;
          try {
            // The installed CLI the hand will run (spawnElanous single entry · universe stamp).
            const { spawnElanous } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
            const child = spawnElanous(['work', 'next', '--help'], { executable: 'eln', stdio: 'ignore', timeout: 15_000 });
            activeChild = child;
            const settle = (ok: boolean): void => { activeChild = null; probe = { at: Date.now(), ok }; probing = false; };
            child.once('exit', (code) => { settle(code === 0); });
            child.once('error', () => { settle(false); });
            child.unref();
          } catch { activeChild = null; probe = { at: now, ok: false }; probing = false; }
        };
        refreshProbe(Date.now());
        let cells: { at: number; state: import('../session-autopilot/goal-drive.js').HandCellState } | null = null;
        return (): import('../session-autopilot/goal-drive.js').HandPullInput | undefined => {
          const now = Date.now();
          refreshProbe(now);
          if (!probe?.ok) return undefined;
          if (!cells || now - cells.at > 60_000) {
            const pullModule = require('./seat-work-pull.js') as typeof import('./seat-work-pull.js');
            const driveModule = require('../session-autopilot/goal-drive.js') as typeof import('../session-autopilot/goal-drive.js');
            cells = { at: now, state: driveModule.handCellState(seat, pullModule.checklistCells()) };
          }
          return { cell: cells.state, workNextAvailable: true };
        };
      })() : undefined;
      autopilot = ap.createAutopilot({
        file: ap.autopilotStateFile(process.cwd()),
        coordinator: isCoordinatorSeat(seat),
        ...(handPull ? { handPull } : {}),
        // GOAL-DRIVE-NARROW ③ — the ledger a continuation must move: current-release cells (id·status·owner) ⊕ the latest
        // result / pr: / receipt: / ✋-outcome mail to this seat. Same fingerprint after a drive turn = no progress.
        ...(seat ? { ledgerFingerprint: (): string | undefined => {
          try {
            const pullModule = require('./seat-work-pull.js') as typeof import('./seat-work-pull.js');
            const cells = pullModule.checklistCells().map((c) => `${c.id}:${c.status}:${c.owner ?? '-'}`).sort().join('|');
            const lastResult = withLedger((store) => {
              const row = store.db.query(`SELECT MAX(id) AS id FROM msg_messages WHERE UPPER(recipient) = ? AND (kind IN ('result', 'receipt') OR reply_to IS NOT NULL
                OR (refs_json IS NOT NULL AND (refs_json LIKE '%"pr:%' OR refs_json LIKE '%"receipt:%' OR refs_json LIKE '%"block:%')))`).get(seat.toUpperCase()) as { id?: number | null } | null;
              return row?.id ?? 0;
            });
            return `${(require('node:crypto') as typeof import('node:crypto')).createHash('sha256').update(cells).digest('hex').slice(0, 16)}:${lastResult}`;
          } catch { return undefined; }
        } } : {}),
        // GOAL-SET-COORD-BY-OP — the receiving seat and the federation ladder decide who may set this seat's goal (read once, on the first goal mail).
        seat,
        federationLadder: (() => {
          let ladder: import('../msg/hand-raise-ladder.js').FederationLadder | null | undefined;
          return () => {
            if (ladder === undefined) {
              try { ladder = (require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js')).loadFederationLadder({ cwd: process.cwd() }); }
              catch { ladder = null; }
            }
            return ladder;
          };
        })(),
        ...(id ? { sessionId: id } : {}),
        raiseDecision: ap.raiseAutopilotDecision,
        raiseRepair: ap.raiseAutopilotAuthRepair,
        postProgress: (goal, due) => { const cardId = ap.raiseGoalProgressCard(goal, due, id ?? undefined); pushNotice(`🚗 목표 임박 · ${goal.title} · ${due} — 진행 카드 ${cardId}`); },
        notify: (line) => { pushNotice(line); render(); },
        // AUTOPILOT-GOAL-CLEARING — loss ledger = seat-state/<SEAT>/LOSS-LEDGER.md when that file exists (else the log).
        ...(() => {
          const ledger = seat ? join(homedir(), 'elanous-hq', 'seat-state', seat, 'LOSS-LEDGER.md') : null;
          return ledger && existsSync(ledger) ? { lossLedger: (line: string) => appendFileSync(ledger, `${line}\n`) } : {};
        })(),
        slowCheck: ap.slowDoneCheck,
      checklistCount: ap.checklistStatusCount,
      });
      autopilot.refresh();
      refreshAutopilotChip();
      autopilotTick = setInterval(() => {
        if (!autopilot) return;
        try {
          // CEO 11-25: keystrokes (focus · scroll · a draft) never pause autopilot — only an explicit hold does.
          autopilot.refresh();
          const resumed = autopilot.tick();
          // AUTOPILOT-GOAL-CLEARING — due nudges · escapes · cleared-by-check lines → one notice each for the model.
          for (const line of autopilot.takeNudges()) queueAutopilotLine(line, 'self-pull');
          if (resumed && !busy) armAutopilotWake('auto-resume', { delayMs: 60_000, reason: `🚗 자율주행 재개: 목표를 향해 이어서 진행${autopilot.state().goal ? ` — ${autopilot.state().goal}` : ''}` });
          refreshAutopilotChip();
        } catch (error) { debug.log('autopilot', 'tick-failed', { error: String(error).slice(0, 200) }); }
      }, 30_000);
      (autopilotTick as { unref?: () => void }).unref?.();
      if (autopilot.isActive() && !busy) armAutopilotWake('boot');
    } catch (error) { debug.log('autopilot', 'start-failed', { error: String(error).slice(0, 200) }); }
  };

  /** Sends the head of the queue through the ordinary idle submit path (slash commands included). */
  let checkingHqQueue = false;
  const dispatchQueued = (hqChecked = false): void => {
    // ELN-QUEUE-PANEL-CTRLC-RACE (2026-11-23 r2): the one funnel every auto-drain knock reaches — the idle watchdog's
    // own doc (core/queue-idle-watchdog.ts): «the wake goes through the same key and the same dispatchQueued path as
    // every other knock» — so the settle's resubmit, the queue's turn-end knock (#38590) and the watchdog's stall wake
    // all land here. While the queue panel is open the person owns the queue: no auto-drain may open a turn over the
    // panel. Items stay put; the watchdog re-knocks after the panel closes. A person's own submit never passes here.
    if (queuePanel) {
      debug.log('tui.next', 'queue-dispatch-held-by-panel', { queued: queue.count });
      return;
    }
    if (editingQueuedItem) {
      debug.log('tui.next', 'queue-dispatch-held-by-edit', { editingId: editingQueuedItem.id, queued: queue.count });
      return;
    }
    if (queue.count > 0 && queue.autoDispatchCount === 0 && heldNotices.length === 0) {
      openLateWakeup();
      return;
    }
    // QUEUE-FINISH-FIRST — while the seat's own work is open, the continuation goes before ordinary (P1/P2) mail.
    // The verdict is the leaf's (decideIdleQueue); here it is only followed. A person's line / P0 still starts now.
    // HUMAN-INPUT-FIRST (CEO 11-30) — a person's line at the head starts now: no continuation or held digest goes first.
    const personHead = queue.peekActionableKind() === 'user';
    if (remoteMail && !hqChecked && !personHead) {
      const ids = queuedMailIds();
      if (ids.length > 0) {
        if (checkingHqQueue) return;
        checkingHqQueue = true;
        void remoteMail.rest({ op: 'queue', ids }).then((facts) => {
          if (busy) return;
          hqQueueFacts = facts as QueueFacts;
          try { seatMailWatcher.recheckQueue(); } finally { hqQueueFacts = null; }
        }).catch(hqRestError).finally(() => {
          checkingHqQueue = false;
          if (!busy) dispatchQueued(true);
        });
        return;
      }
    }
    const finishVerdict = heldNotices.length === 0 && !personHead ? finishFirst.decide(queuedForFinishFirst()) : { kind: 'pass' as const };
    if (finishVerdict.kind === 'hold') { render(); return; }
    if (finishVerdict.kind === 'continue') { render(); runContinuationFirst(); return; }
    // QUEUE-P1-3MIN — deliver-p1: the due P1s leave now (P2 and not-yet-due P1 stay held); open work pauses and resumes.
    const keepHeldIds = finishVerdict.kind === 'pass-unheld' || finishVerdict.kind === 'deliver-p1' ? new Set(finishVerdict.heldIds) : null;
    const pauseNote = finishVerdict.kind === 'deliver-p1' && finishVerdict.paused ? `\n\n${P1_PAUSE_NOTE}` : '';
    // CAPSULE-C2: reserve before the dequeue — the busy mark exists before the notice chain's await (D7).
    // CAPSULE-C2-FU: a person's line at the head goes before a held notice and is never refused for human-first.
    const door = entryDoor;
    if (!door) return;
    const opener = nextDoorOpener({ headKind: queue.peekActionableKind(), hasHeldNotice: heldNotices.length > 0 });
    const reservation = opener === 'person' ? door.reserveHuman() : door.reserveAuto();
    if (!reservation) return;
    const held = opener === 'held-notice' ? heldNotices.shift() : undefined;
    if (held) {
      keepNoticeHeadMeta(held.id, held.text, [held]);
      turnStartLabel = { door: 'queue-notice', text: held.text, source: held.source ?? undefined, eventId: held.msgId ?? held.id }; // 출처: #38804 — eventId = msgId ?? id(도착·큐·꺼냄 사슬과 같은 id · OP msg:93180)
      dispatchNoticeThroughDoor(held, reservation);
      return;
    }
    if (opener === 'none' && openLateWakeup()) return;
    // SEAT-NOTICE-BUNDLE-DRAIN (OP #128938 · OP 필수 #129540) — 쌓인 알림 전부를 한 턴 묶음으로 연다.
    // 사람 줄이 head면(opener 'person') 묶음을 돌리지 않는다: 그 reservation은 사람 dequeue·dispatch가 쓴다.
    // drainNotices는 head가 알림일 때만(opener 'queue-notice') — 사람 예약을 알림이 가로채지 않는다.
    if (opener === 'queue-notice') {
      const drained = queue.drainNotices(keepHeldIds ? (item) => keepHeldIds.has(item.id) : undefined);
      // QUEUE-FINISH-FIRST — a released digest goes P1 first (arrival order kept inside a class).
      // DIRECTIVE-EXPIRY (Q5 gap) — a held mail that expired or was retracted while it waited leaves the bundle here.
      const bundle = drained.kind === 'notices' ? { ...drained, notices: orderReleased(dropLapsedHeld(drained.notices), finishFirst.waits(), finishFirst.opBatch()) } : drained;
      if (keepHeldIds && bundle.kind !== 'notices') { door.releaseIfUnstarted(reservation); return; }
      if (bundle.kind === 'notices' && bundle.notices.length > 0 && finishVerdict.kind !== 'deliver-p1') finishFirst.noteMailTurn();
      if (bundle.kind === 'notices' && bundle.notices.length > 0) {
        const head = bundle.notices[0]!;
        // SEAT-MAIL-COALESCE-NOTICE — the bundle's seat mail is ONE digest (count + one line per mail · action bodies).
        // BULK-TRIAGE — ≥ 3 notices: one triage card (fixed id) at the head of the ONE bundle turn · logs triage.bulk-card.
        // OP-WAKE-COMMIT-BATCH — the OP batch turn opens with ONE digest whose outcomes are pre-evaluated from facts.
        const pulseDigest = finishFirst.opBatch() && !keepHeldIds ? opPulseDigest(bundle.notices.filter((n) => n.source === 'scheduled-wake').length) : null;
        const joined = `${pulseDigest ? `${pulseDigest}\n\n` : ''}${triageBundleText(`${seatMailBundleText(bundle.notices)}${pauseNote}`, bundle.notices).text}`;
        keepNoticeHeadMeta(head.id, joined, bundle.notices);
        turnStartLabel = { door: 'queue-notice', text: joined, source: head.source ?? undefined, eventId: head.msgId ?? head.id }; // 출처: #38804 — eventId = msgId ?? id
        // OP #129546 ① — 묶음 30통이면 30통 전체가 이 dispatch 한 번에 결속된다(머리만이 아니라):
        // 각 항목은 제 id/msgId 사슬(#38804)을 그대로 가지고 plan link 에 제 본문으로 각각 닿는다.
        const bundled: readonly (typeof heldNotices)[number][] = bundle.notices.map((one) => ({
          id: one.id, text: one.text, remaining: bundle.remaining,
          ...(one.source === undefined ? {} : { source: one.source }),
          ...(one.occurredAt === undefined ? {} : { occurredAt: one.occurredAt }),
          ...(one.msgId === undefined ? {} : { msgId: one.msgId }),
        }));
        dispatchNoticeThroughDoor({ id: head.id, text: joined, remaining: bundle.remaining,
          ...(head.source === undefined ? {} : { source: head.source }),
          ...(head.occurredAt === undefined ? {} : { occurredAt: head.occurredAt }),
          ...(head.msgId === undefined ? {} : { msgId: head.msgId }) }, reservation, bundled);
        return;
      }
    }
    // 출처: main #39526 — 사람 preemption 사슬을 위해 dequeue 는 actionable 항목만 나간다(병합 보존).
    const handoff = queue.dequeueActionable();
    if (handoff.kind !== 'submit') {
      door.releaseIfUnstarted(reservation);
      return;
    }
    if (handoff.afterInterrupt) interruptContextFor ??= handoff.interruptReason ?? 'interrupt';
    // mf1(#38102 r4): a notice is not the person — it opens its own turn through the door (one notice, one turn,
    // one chain: dispatchQueuedExternalEventOne). The composer, the draft and noteHumanTurn are untouched; the model
    // alone sees the one-line source head («[notice · seat-mail]») on the turn it answers.
    if (handoff.itemKind === 'notice') {
      keepNoticeHeadMeta(handoff.id, handoff.text, [handoff]);
      // OBSERVE-TURN-EVENT-LIFECYCLE — 재생하는 알림의 문 라벨(비동기라 startChatTurn 이 텍스트로 대조).
      turnStartLabel = { door: 'queue-notice', text: handoff.text, source: handoff.source ?? undefined, eventId: handoff.msgId ?? handoff.id }; // 출처: #38804 — eventId = msgId ?? id(도착·큐·꺼냄 사슬과 같은 id · OP msg:93180)
      dispatchNoticeThroughDoor({ id: handoff.id, text: handoff.text, remaining: handoff.remaining,
        ...(handoff.source === undefined ? {} : { source: handoff.source }),
        ...(handoff.occurredAt === undefined ? {} : { occurredAt: handoff.occurredAt }),
        ...(handoff.msgId === undefined ? {} : { msgId: handoff.msgId }) }, reservation); // 출처: #38804 — held 재접수로 되돌아도 msgId 사슬 유지
      return;
    }
    // A queued person's line replays Enter, which takes the door as a person.
    door.releaseIfUnstarted(reservation);
    // 대기열에서 나가는 것도 사람이 쳐 둔 턴이다 — 골 이어가기의 연속·지문을 비운다(r3 must-fix).
    goalContinue?.noteHumanTurn(); agentEvents.resume(); needsHuman.resumed(); clearBlockedNotices();
    finishFirst.noteHumanTurn();
    noteAutopilotHuman();
    personTurnStarted = true;
    // OBSERVE-TURN-EVENT-LIFECYCLE — 재생하는 대기 사용자 줄의 문 라벨(replay Enter → startChatTurn 이 읽는다).
    // HUMAN-INPUT-FIRST — after an automatic turn (or a boot/restart) every other person chat line still waiting goes with
    // this one (one turn, typed order); until that turn starts the text stays in the restart mirror (never only in memory).
    const followers = bundleWaitingPersonLines && isTurnTypeaheadSteerable(handoff.text) ? queue.takePersonChatFollowers() : [];
    const personTurnText = [handoff.text, ...followers.map((item) => item.text)].join('\n\n');
    personLineInFlight = personTurnText;
    mirrorPersonQueue();
    if (followers.length > 0) debug.log('tui.next', 'person-lines-bundled', { count: followers.length + 1, length: personTurnText.length });
    const candidate = queue.replacementCandidate(handoff.id);
    const candidateOld = candidate ? queue.get(candidate.candidateFor) : undefined;
    // The old item's status at dispatch decides the wording (queued vs already delivered); cancelled → no line.
    const candidateLine = candidate && candidateOld
      ? replacementCandidateContextLine(candidate, candidateOld.text, candidateOld.status)
      : null;
    replacementContextFor = candidateLine ? { text: personTurnText.trim(), line: candidateLine } : null;
    turnStartLabel = { door: 'queue-user', text: personTurnText.trim(), itemId: handoff.id, eventId: handoff.msgId ?? handoff.id }; // 출처: #38804 — eventId = msgId ?? id(itemId 는 #92565 규칙 그대로 · OP msg:93180)
    restoreDraft = draftToRestoreAfterQueuedSubmission(input.editor.text, personTurnText);
    input.setText(personTurnText);
    focus = 'input';
    input.clearHistory();
    debug.log('tui.next', 'queue-dispatched', { length: personTurnText.length, remaining: handoff.remaining - followers.length });
    replay.push(syntheticEnterKey);
  };

  /** Apply the execution-side snapshot captured when Esc was pressed. */
  const applyShellEscDecision = (): void => {
    shellEscSnapshotPending = false;
    const shellDecision = nextTuiShellEscDecision(activeShellCalls, monotonicNowMs());
    if (shellDecision !== 'confirm') {
      turnAbort?.abort();
      queue.markInterrupted('esc');
      status = '응답 취소 중';
    } else {
      stopConfirmationSelection = 1;
      stopConfirmationKind = shellDecision === 'confirm' ? 'long-shell' : 'turn';
      status = shellDecision === 'confirm' ? '긴 셸 명령 중단 확인 · 기본 N' : '응답 중단 확인 · 기본 N';
    }
    render();
  };

  const applyPushNowDecision = (requestId: string, outcome: 'ready' | 'interrupted' | 'deferred', activeTools: string[]): void => {
    if (requestId !== pushNowRequestId) return;
    if (outcome === 'ready') {
      if (!busy || queue.count === 0 || pushNowPhase !== 'checking') {
        pushNowSnapshotPending = false;
        pushNowRequestId = null;
        pushNowPhase = null;
        return;
      }
      pushNowPhase = 'committing';
      if (pushNowCommit.current?.(requestId) !== true) {
        pushNowSnapshotPending = false;
        pushNowRequestId = null;
        pushNowPhase = null;
        status = '도구 상태 확인 불가 · 대기 입력 유지';
      }
      render();
      return;
    }
    pushNowSnapshotPending = false;
    pushNowRequestId = null;
    // The child has committed an interrupt, but the turn can still emit events until it settles.
    if (outcome !== 'interrupted') pushNowPhase = null;
    if (!busy || queue.count === 0) return;
    if (outcome === 'deferred') {
      status = '작업 중 · 완료 뒤 대기 입력 전송';
      debug.log('tui.next', 'queue-push-now', { count: queue.count, action: 'deferred', tools: activeTools, requestId });
    } else {
      turnAbort?.abort();
      status = '⚡ 지금 밀어 넣기 · 대기 입력 전송 중';
      debug.log('tui.next', 'queue-push-now', { count: queue.count, action: 'interrupt', requestId });
    }
    render();
  };

  /** One chat turn on the shared REPL child — a person's submit, or an internal turn the door opened (banner). */
  // MSG-SOURCE-HIERARCHY: who sent the running turn (absent = a person at the keyboard).
  let turnFrom: import('../session/index.js').MessageSource | undefined;
  // HAND-LLM-ERROR-AUTO-RESUME — the TUI's own pending backoff retry for a transient provider failure:
  // keyed by the failed turn's text so only the SAME text spends the attempt budget (≤ TURN_AUTO_RETRY_MAX_ATTEMPTS).
  // Any other turn starting (a person's line, another notice) cancels the pending timer; the run-doctor
  // graph stays the backstop for a persistent failure after the cap.
  let turnAutoRetry: { text: string; cause: string; attempt: number; timer: ReturnType<typeof setTimeout> | null } | null = null;
  const clearTurnAutoRetry = (): void => {
    if (turnAutoRetry?.timer !== null && turnAutoRetry?.timer !== undefined) clearTimeout(turnAutoRetry.timer);
    turnAutoRetry = null;
  };
  // HUMAN-INPUT-FIRST PR-B ⑤ — a person's line waiting `yieldAfterSeconds` behind an AUTOMATIC turn (a turn not opened by
  // the person's own submit — `{kind:'human'}` is passed explicitly there, so absent = auto) makes it yield through the
  // same urgent-steer path as Ctrl+Enter; while lines wait the frame repaints each second for the «Ns» mark.
  const humanFirstPolicy = readHumanInputFirstPolicy();
  const personYieldTimer = setInterval(() => {
    observeSeatHold();
    if (!busy || tuiClosed) return;
    const waiting = queue.items.filter((item) => item.kind === 'user' && item.mode === 'chat');
    if (waiting.length === 0) return;
    const due = personYieldDue({ autoTurnRunning: turnFrom?.kind !== 'human', waiting, urgentIds: urgentPersonIds,
      now: Date.now(), yieldAfterMs: humanFirstPolicy.yieldAfterMs });
    if (due.length > 0) {
      interruptWithPersonLines('', 'yield');
      for (const itemId of due) urgentPersonIds.add(itemId); // one yield per line, even when it fell back to push-now
    }
    render();
  }, 1000);
  personYieldTimer.unref?.();
  // CAPSULE-C2 (flag on): no turn without the door's reservation — two openers can never run two turns.
  // CAPSULE-C2-FU: a throw before setBusy(true) ends the door ('failed') instead of locking it forever.
  // JUD hold #123230 — return runDoorTurn's boolean: false = the door REFUSED the reservation (body
  // never ran, nothing threw) — the notice intake ack binds to that, never to silence.
  const startChatTurn = (turnText: string, banner?: string, from?: import('../session/index.js').MessageSource, workReferences?: readonly import('../core-turn/seat-owner-check.js').WorkReference[]): boolean =>
    runDoorTurn(entryDoor, () => busy, () => { startChatTurnBody(turnText, banner, from, workReferences); });
  const startChatTurnBody = (turnText: string, banner?: string, from?: import('../session/index.js').MessageSource, workReferences?: readonly import('../core-turn/seat-owner-check.js').WorkReference[]): void => {
    const turnRunId = randomUUID();
    activeTurnRunId = turnRunId;
    turnFrom = from;
    // HAND-LLM-ERROR-AUTO-RESUME — only the retry's own resubmit may spend the pending timer; any other
    // turn text (a person's line, another notice) cancels the scheduled retry — its failure card stands.
    if (turnAutoRetry !== null && turnAutoRetry.text !== turnText) clearTurnAutoRetry();
    // HUMAN-INPUT-FIRST — a person submit passes {kind:'human'} explicitly; anything else is an automatic turn.
    bundleWaitingPersonLines = from?.kind !== 'human';
    // SESSION-AUTOPILOT — the running turn's origin: goal writes in an autonomous turn become proposal cards.
    try { autopilot?.noteTurnStart(from?.kind === 'human' ? 'human' : 'auto', from?.kind === 'human' ? turnText : undefined); } catch { /* fail-open */ }
    // SCHEDULE-WAKEUP-TURN-CAP: every real turn start gets its own gate turn id (notice/mail/queue turns skip the gate's open paths).
    wakeup?.gate.noteTurnStarted();
    // RAIL30 ① — only a mail-opened turn counts toward the sender-side back-pressure's turns/h (self-wakes · goal drive do not).
    divertedFeed?.noteTurnStarted(turnOpenedByMail(from, pendingNoticeTurn !== null && pendingNoticeTurn.text === turnText ? pendingNoticeTurn.source
      : turnStartLabel?.door === 'queue-notice' ? turnStartLabel.source ?? null : null));
    // Which plan item (if any) this turn works for: a dispatched plan notice, or an automatic follow-up of one.
    const planChainNotice = seatPlanLink?.turnStarted(turnText, banner !== undefined) ?? null;
    activity = [];
    graphProgressLine = null;
    graphView = createRunnerProgressProjector();
    nodeLivenessTui.reset();
    agents = [];
    activeShellCalls.clear();
    activeToolCalls.clear();
    visibleToolActivity = [];
    turnCapsuleLabel = sanitizeCapsuleTaskLabel(turnText);
    turnDelegationFailed = typeof banner === 'string' && /delegat(?:ed work directly|ion-fallback)/iu.test(banner);
    const stepMatch = typeof banner === 'string' ? /(\d+)\/(\d+)/u.exec(banner) : null;
    turnStep = stepMatch ? { current: Number(stepMatch[1]), total: Number(stepMatch[2]) } : undefined;
    steerJoinMarks = [];
    turnBlockAnchor = null;
    toolTextOffsets.clear();
    stopConfirmationSelection = null;
    stopConfirmationKind = null;
    pushNowSnapshotPending = false;
    pushNowRequestId = null;
    pushNowPhase = null;
    const attachments = [...atAttachmentTokens].filter(([token]) => turnText.includes(token)).map(([, path]) => path);
    // A person's typed/pasted image path («@/tmp/shot.png» · a bare absolute path) is image input too, even
    // when it never went through the picker or the paste hook. Notice/mail turns never auto-attach.
    if (from === undefined || from.kind === 'human') {
      for (const path of imagePathMentions(turnText, process.cwd())) if (!attachments.includes(path)) attachments.push(path);
    }
    if (!id) {
      id = createSession({ source: 'tui' }).id;
      setTuiForegroundSessionId(id);
      bindWakeupSession?.(id);
      restoreMessageBlockSession(id);
      setActiveSessionId(id);
      session = loadSession(id);
      backgroundJobs.setSessionId(id);
    }
    const turnSessionId = id;
    // mf1(#38102 r4): only the exact notice text dispatched a moment ago claims the source head.
    const noticeTurn = pendingNoticeTurn !== null && pendingNoticeTurn.text === turnText ? pendingNoticeTurn : null;
    const ceoTurn = noticeTurn ? ceoNoticeRefs.get(noticeTurn.id) : undefined;
    if (noticeTurn) ceoNoticeRefs.delete(noticeTurn.id);
    const noticeSource = noticeTurn?.source ?? null;
    const noticeMeta = noticeTurn ? noticeHeadMeta.get(noticeTurn.id) : undefined;
    if (noticeTurn) noticeHeadMeta.delete(noticeTurn.id);
    // INBOX-1E-A — the seat turn carrying these msgIds takes its bus events now (bus receipt turn-life:event-dequeued).
    if (noticeTurn && noticeSource === 'seat-mail') {
      const labelEventId = turnStartLabel?.eventId;
      const busMsgIds = noticeMeta?.msgIds ?? noticeMeta?.parts?.map((part) => part.msgId) ?? (labelEventId !== undefined ? [Number(labelEventId)] : []);
      seatMailBusBridge?.turnStarted(busMsgIds.filter((msgId) => Number.isFinite(msgId)));
    }
    pendingNoticeTurn = null;
    const replacementContextLine = replacementContextFor !== null && turnText.trim() === replacementContextFor.text
      ? replacementContextFor.line
      : null;
    replacementContextFor = null;
    let stopSteerApplied: (() => void) | null = null;
    staleInstall.check();
    setBusy(true);
    // OBSERVE-TURN-EVENT-LIFECYCLE — 턴 시작(재생·알림은 라벨 텍스트 대조, 아니면 human 문).
    try {
      const label = turnStartLabel;
      const matched = label !== null && label.text === turnText.trim();
      const resolvedSource = matched ? (label!.source ?? noticeSource ?? label!.door) : (noticeSource ?? 'human');
      emitTurnLife('turn-life:turn-start', {
        door: matched ? label!.door : 'human',
        source: resolvedSource,
        ...(matched && label!.itemId !== undefined ? { itemId: label!.itemId } : {}),
        ...(matched && label!.eventId !== undefined ? { eventId: label!.eventId } : {}), // 출처: TC #92565 — 라벨 세터의 itemId 규칙 그대로 eventId 일치
        turnSessionId,
      });
      try { recordTurnStart(matched ? label!.door : 'human', matched ? label!.source : undefined); } catch { /* fed-state fail-open */ }
      vanishTurnDoor = matched ? label!.door : 'human';
      vanishTurnSource = resolvedSource;
      if (matched) turnStartLabel = null;
    } catch { /* observability is fail-open */ }
    lastTurnEndStatus = null;
    telemetrySessionId = turnSessionId;
    const turnStartedAt = performance.now();
    const turnStartedWallAt = Date.now();
    runningTurnStartedAt = turnStartedWallAt;
    chatTurnActive = true;
    turnElapsedMs = 0;
    measuredUsage = undefined;
    streamedOutputChars = 0;
    if (turnElapsedTimer !== null) clearInterval(turnElapsedTimer);
    turnStallWatch = createTurnStallWatch({ now: () => performance.now(), limitMs: options.turnStallLimitMs });
    turnStallHandled = false;
    turnStallStatus = null;
    turnElapsedTimer = setInterval(() => {
      if (tuiClosed || !busy || id !== turnSessionId) return;
      turnElapsedMs = nextTuiElapsedMs(turnStartedAt, performance.now(), turnElapsedMs);
      // A silent turn that never ends keeps queued input waiting forever (E/D stall evidence): stop it like Esc.
      const registryRunningChildren = readTuiSubagentStatusFromBridge(
        getActiveAgentWorkerBridge(),
        [turnSessionId, session?.meta?.id, process.env.ELS_PANE_ID],
        agents.filter((agent) => agent.status === 'running').length,
        { maxAgeMs: subagentStatusMs },
      ).runningChildrenCount;
      const verdict = turnStallWatch.check({ running: activeShellCalls.size + activeToolCalls.size + registryRunningChildren });
      if (verdict.stalled && !turnStallHandled && turnAbort && !turnAbort.signal.aborted) {
        turnStallHandled = true;
        debug.log('tui.next', 'turn.stalled', { sessionId: turnSessionId, idleMs: Math.round(verdict.idleMs), queued: queue.count,
          streamedChars: streamedOutputChars ?? 0, elapsedMs: Math.round(turnElapsedMs ?? 0) }, { level: 'warn' });
        queue.markInterrupted('stream-stall');
        turnStallStatus = `No output for ${stallMinutes(verdict.idleMs)} min · turn stopped${queue.count > 0 ? ' · queued input is sent next' : ''}`;
        status = turnStallStatus;
        turnAbort.abort('stall');
      }
      renderBusyCapped();
    }, 250);
    // herdr pane 이면 턴 시작·끝을 working → idle 로 신고한다(`eln herdr prompt --wait` 가 이것을 기다린다).
    // 녹음기는 startTuiSelfReport 가 이미 열었다 — 없으면 아무것도 안 한다.
    reportTuiTurn('busy');
    // 턴 시작도 진전이다(SURVIVAL-PROGRESS-CLOCK) — 마지막 진전 시각의 0초를 잡는다.
    reportTuiProgress();
    // An internal turn says where it came from (classic «↻ 자동 재개(<origin>): <이유>») instead of looking typed.
    // TUI-GOAL-INTERIM-QUIET — the log draws a recognized internal input in place («↻ 자동 재개(<origin>)»), so the
    // notice list would only repeat it under the last reply; the status line still names it while the turn runs.
    // A207 — the running status is immediate (a turn that never opens must still say it is
    // running). Only «↻ Continuing» waits until the turn handle has actually returned.
    status = '응답 중 · Esc 취소';
    render();
    dashboardRuntime.beginTurnStartSegments(turnSessionId);
    // 이번 턴이 만든 답만 골 이어가기 판정에 쓴다 — 시작 때 세션 길이를 잡아 둔다.
    const messagesAtTurnStart = messages.length;
    // BULK-TRIAGE — a person's long compound ask (≥ 400 chars · ≥ 3 asks) gets the triage card at its head; the
    // person's own text follows untouched (never dropped). Notice turns already carry their bundle card.
    const pastedDocument = pastedSubmissions.delete(turnText.trim());
    const modelTurnText = !noticeTurn && !pastedDocument && (from === undefined || from.kind === 'human') ? triageHumanText(turnText).text : turnText;
    const turn = startNextTuiTurn({ sessionId: turnSessionId, text: modelTurnText }, {
      run: async ({ sessionId, text, signal }, onDelta, onCompact, onNotice, onAgent, onStatus, onMessageBlock) => {
        const { runLocalChatTurn, onLocalChatBackgroundStatus, onLocalChatSelfHealthStatus, requestLocalChatShellActivitySnapshot, requestLocalChatPushNow, commitLocalChatPushNow,
          requestLocalChatSteer, retractLocalChatSteer, onLocalChatSteerApplied } = await import('../tui-client/local-chat-turn.js');
        // A207 — a cancel that lands while the module is loading never starts the chat turn,
        // and never paints «↻ Continuing». The running status was already drawn above.
        if (signal.aborted || id !== turnSessionId) return { goalComplete: false };
        shellActivitySnapshotRequest.current = () => requestLocalChatShellActivitySnapshot(sessionId);
        pushNowRequest.current = (requestId) => requestLocalChatPushNow(sessionId, requestId);
        pushNowCommit.current = (requestId) => commitLocalChatPushNow(sessionId, requestId);
        // A200 — steer IPC (absent in older module doubles: input then simply waits for the turn end).
        if (typeof requestLocalChatSteer === 'function' && typeof onLocalChatSteerApplied === 'function') {
          steerRequest.current = (steerId, steerText, urgent = false, seatMail, steerAttachments = []) => !signal.aborted && requestLocalChatSteer(sessionId, steerId, steerText, urgent, seatMail, steerAttachments);
          steerRetract.current = (steerIds) => { if (typeof retractLocalChatSteer === 'function') retractLocalChatSteer(sessionId, steerIds); };
          stopSteerApplied?.();
          stopSteerApplied = onLocalChatSteerApplied(sessionId, (steerIds) => {
            if (!busy || id !== turnSessionId) return;
            busWakeApplied?.(steerIds);
            // The person's own lines that join now are echoed into the transcript where they joined (below the
            // tool results, above the next answer) and saved, so the next turn's history carries them too.
            const joinedLines = joinedSteerRows(queue.items, steerIds, () => new Date().toISOString());
            const applied = queue.markSteered(steerIds);
            // TUI-STEER-ECHO-BELOW-LATEST-TOOL — the line shows under the tool rows and streamed text the model already
            // produced, above everything after it (chat view: live flow · log view: later blocks anchor below the row).
            const textAt = streamPreview?.sessionId === turnSessionId ? streamPreview.text.length : 0;
            for (const row of joinedLines)
              steerJoinMarks = [...steerJoinMarks, { text: stripQueueModelContext(row.content), toolIds: visibleToolActivity.map((tool) => tool.id), textAt }];
            for (const row of joinedLines) {
              const persisted = appendMessage(sessionId, row);
              debug.log('tui.transcript', 'steer-echo', { sessionId, chars: row.content.length });
              // MIDTURN-STEER-ORDER-PERSIST — the ledger row (index · ts = the answer-vanished createdAt) for triage.
              debug.log('tui.transcript', 'steer-persisted', { sessionId, ledgerIndex: persisted.messageCount - 1, ts: row.ts });
            }
            if (joinedLines.length > 0) {
              session = loadSessionIncremental(sessionId);
              vanishReload ??= 'session-reload';
              messages = session ? displayAfterReload(sessionId, session.messages, 'steer') : messages;
              const joinedAt = liveJoinedSteerIndexes(messages, runningTurnStartedAt ?? 0).at(-1);
              if (joinedAt !== undefined) turnBlockAnchor = joinedAt;
              debug.log('tui.transcript', 'steer-echo-placed', { sessionId, tools: visibleToolActivity.length, textAt, rowIndex: joinedAt ?? -1 });
            }
            let mailApplied = 0;
            for (const steerId of steerIds) {
              const msgId = mailSteers.get(steerId);
              if (msgId === undefined) continue;
              mailSteers.delete(steerId);
              removeQueuedNotice({ source: 'seat-mail', msgId });
              mailApplied += 1;
              debug.log('tui.next', 'seat-mail-steer-applied', { msgId, steerId });
              // SEAT-QUEUE-PRIORITY-LANES ② — the model has the mail in this request: that is «seen» on the ledger now, not
              // at the end of a later notice turn (OP 11-30: a crown steered in 1 s stayed unread 8–20 min, the 60-s safety
              // net knocked a busy pane, and the sender read «not confirmed» and posted again).
              try {
                const seat = detectSeat(process.cwd())?.seat;
                if (seat && remoteMail) remoteMail.client.receipts.record({ messageId: msgId, recipient: seat, state: 'seen', queueItemId: steerId });
                else if (seat) withLedger((store) => store.recordReceipt({ messageId: msgId, recipient: seat, state: 'seen', source: 'tui-queue', evidence: `steer:${steerId}` }));
              } catch (error) { debug.log('msg.receipt-writer', 'record-failed', { msgId, state: 'seen', via: 'steer', error: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); }
            }
            if (applied + mailApplied === 0) return;
            pushNotice('Steer applied');
            status = '조향 반영 · 응답 중 · Esc 취소';
            debug.log('tui.next', 'steer-applied', { count: applied, remaining: queue.count });
            render();
          });
        }
        observeSession(sessionId, onLocalChatBackgroundStatus, onLocalChatSelfHealthStatus);
        const interruptContext = interruptContextFor;
        // Model-context lines, outermost first: interrupted-on-purpose → «대체 후보» → the person's words.
        const withCandidate = replacementContextLine ? withReplacementCandidateContext(text, replacementContextLine) : text;
        // mf1(#38102 r4): the notice turn carries the one-line source head for the model only; the person's
        // view is stripped back to the notice text (public-history, like the interrupt/candidate heads).
        const withNotice = noticeSource !== null ? withQueueNoticeContext(withCandidate, noticeSource, noticeMeta) : withCandidate;
        const passiveCarry = preparePassiveResultCarry(queue, withNotice);
        // SEAT-MAIL-WAKE-CROWN-COS-ONLY — held mail rides this turn's input as one «결정 필요 n · 목록» block (pull · no wake of its own).
        const heldCarry = seatQuietMail.carry(passiveCarry.text);
        const childText = interruptContext !== null ? withInterruptedOnPurposeContext(heldCarry.text, interruptContext) : heldCarry.text;
        if (noticeSource !== null) debug.log('tui.next', 'turn-notice-context', { source: noticeSource, chars: text.length });
        if (replacementContextLine) debug.log('tui.next', 'turn-replacement-candidate-context', { chars: text.length });
        if (interruptContext !== null) debug.log('tui.next', 'turn-after-interrupt', { chars: text.length });
        if (signal.aborted || id !== turnSessionId) return { goalComplete: false };
        // A207 — «↻ Continuing» only after runLocalChatTurn has returned its handle. A throw
        // during that open never paints the banner. The running status is already on screen.
        let turnOpenPainted = false;
        const paintTurnOpen = (): void => {
          if (turnOpenPainted || signal.aborted || id !== turnSessionId) return;
          turnOpenPainted = true;
          if (!banner || internalTurnOriginOfText(turnText)) return;
          pushNotice(banner);
          renderBusyCapped();
        };
        const opened = runLocalChatTurn(sessionId, childText, signal, undefined, undefined, (...args) => {
          const [delta, replace, source] = args;
          turnStallWatch.touch();
          if (!signal.aborted && id === sessionId && !replace && source === 'assistant-text') {
            streamedOutputChars = Math.min(Number.MAX_SAFE_INTEGER, (streamedOutputChars ?? 0) + delta.length);
          }
          onDelta(...args);
        },
          { onCompact: (outcome) => onCompact(outcome.status ?? ''), onMessageBlock,
            onMeasuredUsage: (usage) => {
              if (id !== turnSessionId || !busy) return;
              measuredUsage = usage;
              renderBusyCapped();
            } }, attachments, onStatus, onAgent,
          (event) => {
            turnStallWatch.touch();
            if (event.phase === 'snapshot') {
              activeShellCalls.clear();
              for (const call of event.calls) activeShellCalls.set(call.id, { name: call.name, startedAtMonotonicMs: call.startedAtMonotonicMs });
              if (shellEscSnapshotPending) applyShellEscDecision();
              else render();
              return;
            }
            if (event.phase === 'start') {
              activeShellCalls.set(event.id, { name: event.name, startedAtMonotonicMs: event.startedAtMonotonicMs });
              status = 'Bash 실행 · Esc 취소';
            } else {
              activeShellCalls.delete(event.id);
              status = '응답 중 · Esc 취소';
            }
            render();
          }, (event) => {
            turnStallWatch.touch();
            if (!busy || id !== turnSessionId) return;
            // Child stdout orders deltas and tool events; flush the throttled preview so the offset matches.
            if (event.phase !== 'finish') turn.flushPreview();
            visibleToolActivity = updateToolActivity(visibleToolActivity, event, performance.now());
            if (event.phase === 'finish' && event.failed === true && isDelegationTool(event.name)) {
              turnDelegationFailed = true;
            }
            const textAt = streamPreview?.sessionId === turnSessionId ? streamPreview.text.length : 0;
            for (const callId of event.phase === 'snapshot' ? event.calls.map((call) => call.id) : event.phase === 'start' ? [event.id] : [])
              if (!toolTextOffsets.has(callId)) toolTextOffsets.set(callId, textAt);
            if (event.phase === 'snapshot') {
              activeToolCalls.clear();
              for (const call of event.calls) activeToolCalls.set(call.id, call.name);
            } else if (event.phase === 'start') activeToolCalls.set(event.id, event.name);
            else activeToolCalls.delete(event.id);
            // The execution-side set decides interruption; this mirror shows live non-shell work.
            const nonShellTools = [...new Set([...activeToolCalls.values()].filter((name) => name !== 'Bash' && name !== 'RunShell'))];
            if (nonShellTools.length > 0) {
              status = '도구 실행 · Esc 취소';
              render();
            } else if (event.phase === 'finish' && event.name !== 'Bash' && event.name !== 'RunShell') {
              status = '응답 중 · Esc 취소';
              renderBusyCapped();
            } else renderBusyCapped();
          }, (event) => applyPushNowDecision(event.requestId, event.outcome, event.activeTools),
          (event) => {
            if (!busy || id !== turnSessionId) return;
            graphProgressLine = graphProgressStatus(event);
            graphView.observe(event);
            nodeLivenessTui.observe(event, runningToolLabel(visibleToolActivity)?.name);
            reportTuiProgress();
            render();
          }, turnFrom, () => {
            passiveCarry.commit();
            heldCarry.commit();
            // A child pipe flush is the best available delivery boundary, not provider acknowledgement.
            if (interruptContext !== null && interruptContextFor === interruptContext) interruptContextFor = null;
          }, workReferences);
        paintTurnOpen();
        return opened;
      },
      onProgress: reportTuiProgress,
      // A207 — the banner is painted in run() after the turn handle returns. This still
      // closes the turn-start timing segment on the first stream byte, not before it.
      onStreamOpen: () => dashboardRuntime.endTurnStartSegments(turnSessionId, 'stream-open'),
      // TUI-ANSWER-VANISH-ON-TOOLCALL — the cleared pre-tool lines stay on screen above the tool rows.
      onHeldAnswer: (text) => {
        let anchor = -1;
        for (let index = messages.length - 1; index >= 0 && anchor < 0; index -= 1)
          if (messages[index]!.role === 'user' && stripQueueModelContext(messages[index]!.content) === turnText) anchor = index;
        // The displayed bubble of that row (a long notice body is folded · public-history ⑤), so the anchor matches.
        // ELN-TRANSCRIPT-APPEND-ONLY: the live preview keeps this text on screen while the turn runs (no duplicate rows);
        // the settled transcript gets it at settle, above the final round.
        if (anchor >= 0) heldDuringTurn.set(turnSessionId, { anchor, userContent: publicUserText(messages[anchor]!.content), text });
      },
      onPreview: (preview, replace, source) => {
        // A replaced reply restarts the text; earlier tools now precede all of it.
        if (replace) for (const callId of toolTextOffsets.keys()) toolTextOffsets.set(callId, 0);
        if (replace && steerJoinMarks.length > 0) steerJoinMarks = steerJoinMarks.map((mark) => ({ ...mark, textAt: 0 }));
        // TUI-KEEP-TRANSCRIPT-ON-COMPACT ② — a replaced preview stays on screen as one folded «previous attempt» line.
        if (replace && streamPreview?.sessionId === turnSessionId) {
          const shown = streamPreview.assistantText ? nextAssistantPreviewText(streamPreview.text) : streamPreview.text;
          const attempt = previousAttemptMarker(shown, preview);
          if (attempt) {
            if (id === turnSessionId && messages.length > 0) {
              turnEndMarkers.set(turnSessionId, [...(turnEndMarkers.get(turnSessionId) ?? []),
                { afterMessageIndex: messages.length - 1, text: attempt.text, tone: 'dim', detail: attempt.detail }]);
              debug.log('tui.transcript', 'preview-replaced', { sessionId: turnSessionId, chars: shown.length, kept: true });
            } else debug.log('tui.transcript', 'answer-vanished', { sessionId: turnSessionId, cause: 'preview-replace',
              chars: shown.length, preview: vanishPreview(shown) }, { level: 'info' });
          }
        }
        // The REPL tags only session/chat onText; tool, reasoning and diagnostic frames stay separate.
        streamPreview = { sessionId: turnSessionId, text: preview, assistantText: source === 'assistant-text' };
        const progress = preview ? streamReplyProgress(turnSessionId) : null;
        activity = progress ? streamReplyLines(progress, process.stdout.columns || 80) : [];
        renderBusyCapped();
      },
      onCompact: (compactStatus) => {
        turnStallWatch.touch();
        // Compaction details may include child diagnostics; the basic chat shows only the state.
        // Settlement still reports the count. A head of Compacted folds to done and
        // drops both the count and Turn done from the 24-row footer.
        if (/^Compacted \d+→\d+ messages$/.test(compactStatus)) lastCompactCount = compactStatus;
        status = projectUserReplyStatus(compactStatus);
        session = loadSessionIncremental(turnSessionId);
        // A status without counts (not fired · failed) is no compaction point — reload as any other reload.
        const compactedDisplay = /^Compacted\b/.test(compactStatus)
          ? displayAfterCompaction(turnSessionId, session?.messages, compactStatus)
          : displayAfterReload(turnSessionId, session?.messages ?? [], 'compact-not-fired');
        observeTranscriptReload(messages, compactedDisplay, 'compact', turnSessionId);
        vanishReload = 'compact-reload';
        messages = compactedDisplay;
        expandedToolBlocks.clear();
        render();
      },
      onNotice: (line) => { turnStallWatch.touch(); pushNotice(line); render(); },
      onStatus: (line) => {
        if (isNextTuiContextCountStatus(line)) return;
        turnStallWatch.touch();
        status = projectUserReplyStatus(line);
        renderBusyCapped();
      },
      onAgent: (event) => {
        turnStallWatch.touch();
        agents = applyAgentEvent(agents, event);
        reportTuiProgress();
        render();
      },
      onMessageBlock: (block) => {
        turnStallWatch.touch();
        const state = messageBlockSessions.restore(turnSessionId);
        upsertMessageBlock(state, block, Math.max(0, turnBlockAnchor ?? messagesAtTurnStart));
        messageBlockSessions.save(turnSessionId, state);
        if (id === turnSessionId) {
          // TUI-LONG-PASTE-SPIN — blocks stream every ~170 ms; the store (8.7 MB on the OP seat) is reloaded and merged
          // at most once per MESSAGE_BLOCK_RELOAD_MS, the latest block always lands (trailing reload).
          scheduleMessageBlockReload(turnSessionId);
          messageBlocks = state.blocks;
          messageBlockLevels = state.levels;
          messageBlockRawTexts = state.rawTexts;
          messageBlockAfterMessageIndexes = state.afterMessageIndexes;
        }
        reportTuiProgress();
        if (id === turnSessionId) render();
      },
      onSettled: async (outcome) => {
        if (turnElapsedTimer !== null) clearInterval(turnElapsedTimer);
        turnElapsedTimer = null;
        turnElapsedMs = nextTuiElapsedMs(turnStartedAt, performance.now(), turnElapsedMs);
        // Read before the per-turn counters are cleared: did anything answer at all (reply text or a tool)?
        const turnResponded = (streamedOutputChars ?? 0) > 0 || visibleToolActivity.length > 0;
        // OBSERVE-TURN-EVENT-LIFECYCLE — 턴 종료(stalled 는 stall 감시 판정 · toolMsMax 는 여기서 모른다 → 생략).
        try {
          emitTurnLife('turn-life:turn-end', {
            door: vanishTurnDoor ?? 'human',
            source: vanishTurnSource ?? vanishTurnDoor ?? 'human',
            turnSessionId,
            reason: turnStallHandled ? 'stalled' : outcome.goalStopReason === 'max_turns' ? 'max_turns' : outcome.kind,
            elapsedMs: Math.round(turnElapsedMs ?? 0),
            responded: turnResponded,
            queued: queue.count,
          });
        } catch { /* observability is fail-open */ }
        // CAPSULE-C2-FU: a stall-abort (turn.stalled) ends the door as 'stopped', not a person's 'cancelled'.
        doorTurnKind = turnStallHandled && outcome.kind === 'cancelled' ? 'stopped' : outcome.kind;
        streamedOutputChars = undefined;
        if (outcome.kind !== 'completed') measuredUsage = undefined;
        pendingEcho = null;
        stopConfirmationSelection = null;
        stopConfirmationKind = null;
        activeShellCalls.clear();
        activeToolCalls.clear();
        shellActivitySnapshotRequest.current = null;
        pushNowCommit.current = null;
        pushNowRequest.current = null;
        steerRequest.current = null;
        steerRetract.current = null;
        mailSteers.clear();
        stopSteerApplied?.();
        stopSteerApplied = null;
        shellEscSnapshotPending = false;
        pushNowSnapshotPending = false;
        pushNowRequestId = null;
        pushNowPhase = null;
        const compactNote = outcome.compacted ? `${lastCompactCount ?? 'Compacted'} · ` : '';
        lastCompactCount = null;
        status = turnStallStatus ?? (outcome.kind === 'cancelled' ? `${compactNote}cancelled · Enter send`
          : outcome.kind === 'failed' ? `${compactNote}reply failed`
            : outcome.goalStopReason === 'max_turns' ? 'Turn cap reached — continuing automatically · or send your next input'
              : `${compactNote}Turn done · Enter send · Ctrl+Q quit`);
        const failure = turnReplyFailureMessage(turnSessionId, outcome.kind === 'failed', outcome.authFailureKind, outcome.error);
        if (failure) {
          try {
            appendMessage(turnSessionId, {
              role: 'assistant', content: failure, ts: new Date().toISOString(), replyFinal: false, replyFailure: true,
              ...(outcome.authFailureKind ? { replyFailureKind: outcome.authFailureKind } : {}),
            });
          } catch (error) {
            // A failed diagnostic write must leave the turn door and queue free to settle.
            debug.log('tui.next', 'reply-failure-persist-failed', {
              sessionId: turnSessionId,
              code: (error as NodeJS.ErrnoException | undefined)?.code,
              error: String(error),
            }, { level: 'warn' });
          }
        }
        session = loadSessionIncremental(turnSessionId);
        // HAND-LLM-ERROR-AUTO-RESUME — a transient provider failure retries itself (backoff 2s→8s→30s, ≤3)
        // without a person's Enter; after the cap the failure card stands and the run-doctor graph
        // (hand-tab-health) takes over: detection, resume input, provider-switch proposal.
        if (outcome.kind !== 'failed') {
          clearTurnAutoRetry();
        } else if (!outcome.authFailureKind && !turnStallHandled) {
          const cause = decideTurnAutoRetry({ error: outcome.error }).cause;
          const retryAttempt = turnAutoRetry?.text === turnText && turnAutoRetry.cause === cause ? turnAutoRetry.attempt : 0;
          const verdict = decideTurnAutoRetry({ error: outcome.error, attempt: retryAttempt });
          clearTurnAutoRetry();
          if (verdict.retry) {
            turnAutoRetry = { text: turnText, cause: verdict.cause!, attempt: verdict.attempt, timer: null };
            status = `${compactNote}Retrying (${verdict.attempt}/${TURN_AUTO_RETRY_MAX_ATTEMPTS} · ${Math.round(verdict.delayMs / 1000)}s): ${verdict.cause}`;
            debug.log('tui.turn-retry', 'scheduled', { sessionId: turnSessionId, attempt: verdict.attempt,
              delayMs: verdict.delayMs, cause: verdict.cause });
            turnAutoRetry.timer = setTimeout(() => {
              if (!turnAutoRetry || tuiClosed || id !== turnSessionId) { clearTurnAutoRetry(); return; }
              turnAutoRetry.timer = null;
              // Another turn (or a queued drain) got there first — the retry falls behind it as a notice.
              const reopened = busy ? false : startChatTurn(turnText, banner, from, workReferences);
              if (reopened) debug.log('tui.turn-retry', 'resubmitted', { sessionId: id, attempt: verdict.attempt });
              else {
                queue.enqueueNotice(turnText, 'llm-error-retry', { occurredAt: Date.now() });
                debug.log('tui.turn-retry', 'requeued', { sessionId: id, attempt: verdict.attempt, busy });
              }
            }, verdict.delayMs);
          } else if (verdict.cause !== null) {
            if (retryAttempt >= TURN_AUTO_RETRY_MAX_ATTEMPTS) status = `Retry limit reached: ${verdict.cause}`;
            debug.log('tui.turn-retry', 'gave-up', { sessionId: turnSessionId, attempts: retryAttempt, cause: verdict.cause });
          }
        } else {
          clearTurnAutoRetry();
        }
        // SEAT-REPLY-DELTA-ONLY — a mail/notice/self-wake turn that repeats its last answer keeps one delta line on
        // screen and in the next turn's context; the full text stays in the ledger row. A person's turn never folds.
        if (outcome.kind === 'completed' && session && !ceoTurn) {
          try {
            // N03-SEED7-FOLD — a request/decision/alert mail turn answers a one-shot question, not a periodic
            // self-check; folding its real answer to «변화 없음» because it reads like the last status (fixture
            // and live LLMs both repeat near-identical text under urgent prompts) hides the answer the sender
            // waited on. Only passive sources (notice, self-wake, info mail) fold.
            // Busy-path seat mail reaches here via `from` (agent/request|decision|alert); idle-path seat mail
            // (background-Agent knock) never builds a `from` at all — its only signal is the notice's own meta.
            const isUrgentMailAnswer = (from !== undefined && from.kind === 'agent'
              && (from.intent === 'request' || from.intent === 'decision' || from.intent === 'alert'))
              || (noticeSource === 'seat-mail' && (noticeMeta?.urgent === true
                || noticeMeta?.mailIntent === 'request' || noticeMeta?.mailIntent === 'decision' || noticeMeta?.mailIntent === 'alert'))
              // COMPLETION-EVENT-ONE — a capsule-done notice (incl. a background Agent's own completion) reports a
              // one-shot result, not a periodic self-check; its idle-path knock never carries a `from` at all, so
              // only the notice source itself can gate the fold here.
              || noticeSource === 'capsule-done';
            const folded = isUrgentMailAnswer ? null
              : foldLedgerReply(session.messages, noticeTurn !== null || (from !== undefined && from.kind !== 'human'));
            if (folded) {
              rewriteSessionMessages(turnSessionId, folded.messages, undefined, 'reply-delta-fold');
              session = loadSessionIncremental(turnSessionId);
              debug.log('tui.reply', 'delta-folded', { similarity: folded.fold.similarity, sameFirstLine: folded.fold.sameFirstLine, sessionId: turnSessionId });
            }
          } catch (error) { debug.log('tui.reply', 'delta-fold-failed', { error: String(error).slice(0, 200) }, { level: 'warn' }); }
        }
        vanishReload ??= 'session-reload';
        messages = displayAfterReload(turnSessionId, session?.messages, 'settled');
        if (turnSessionId === id) scheduleDisplaySnapshot('settled');
        if (ceoTurn && outcome.kind === 'completed' && outcome.goalStopReason !== 'max_turns') {
          const reply = messages.slice(messagesAtTurnStart).filter((row) => row.role === 'assistant' && row.replyFinal === true).at(-1)?.content;
          if (reply) {
            try { postCeoTurnReply({ ...ceoTurn, sessionId: turnSessionId, turnRunId }, reply,
              process.env.ELANOUS_CEO_INGRESS_AUTH ?? ''); }
            catch (error) { debug.log('ceo-channel', 'reply-post-failed', { error: error instanceof Error ? error.message : String(error) }); }
          }
        }
        const turnEndText = formatTurnEndTime(turnStartedWallAt, Date.now(), outcome.kind !== 'completed', backgroundJobs.snapshot()?.running ?? 0);
        // Keep a non-ordinary outcome (cap reached, failed, cancelled, compacted) visible after the
        // turn-end summary; an ordinary completion shows the summary alone (#37966).
        const ordinaryCompletion = outcome.kind === 'completed' && outcome.goalStopReason !== 'max_turns' && !outcome.compacted;
        lastTurnEndStatus = { sessionId: turnSessionId, text: ordinaryCompletion ? turnEndText : `${turnEndText} · ${status}` };
        if (messages.length > 0) {
          const markers = turnEndMarkers.get(turnSessionId) ?? [];
          markers.push({ afterMessageIndex: messages.length - 1, text: turnEndText });
          turnEndMarkers.set(turnSessionId, markers);
        }
        // TUI-ANSWER-VANISH-ON-TOOLCALL — the real wire never sends a replace frame for a
        // tool-round clear (llm.ts emits an empty chunk and chat.ts drops the full flag), so
        // the pre-tool streamed lines live only in the live preview. Hand them to the screen
        // holder before the live state is discarded, so the settled transcript keeps them
        // above the tool rows of the same turn (same holder, settle path).
        const heldRounds = heldDuringTurn.get(turnSessionId);
        if (heldRounds) { heldAnswerRows.set(turnSessionId, heldRounds); heldDuringTurn.delete(turnSessionId); }
        if (!heldAnswerRows.has(turnSessionId) && streamPreview !== null && streamPreview.sessionId === turnSessionId
          && visibleToolActivity.length > 0) {
          const heldText = heldPreToolText(streamPreview, toolTextOffsets);
          if (heldText !== null) {
            let anchor = -1;
            for (let index = messages.length - 1; index >= 0 && anchor < 0; index -= 1)
              if (messages[index]!.role === 'user' && stripQueueModelContext(messages[index]!.content) === turnText) anchor = index;
            if (anchor >= 0) heldAnswerRows.set(turnSessionId, { anchor, userContent: turnText, text: heldText });
          }
        }
        activity = [];
        streamPreview = null;
        // Keep the completed tree visible after settlement, now inline after the turn's user
        // message (above the saved answer) instead of a tail below it; a new turn resets it.
        graphView.settle(Date.now());
        if (visibleToolActivity.length > 0 || graphView.events.length > 0) {
          let anchor = -1;
          for (let index = messages.length - 1; index >= 0 && anchor < 0; index -= 1)
            if (messages[index]!.role === 'user' && stripQueueModelContext(messages[index]!.content) === turnText) anchor = index;
          if (anchor >= 0) {
            // TUI-STEER-ECHO-BELOW-LATEST-TOOL — tool rows split at each joined person row: the ones before it stay under
            // the turn's line, the ones after it sit under that person row.
            const parts = settledToolParts(visibleToolActivity, anchor, liveJoinedSteerIndexes(messages, turnStartedWallAt), steerJoinMarks);
            const entries = parts.map((part, index) => ({ anchor: part.anchor,
              userContent: index === 0 ? publicUserText(messages[part.anchor]!.content) : stripQueueModelContext(messages[part.anchor]!.content),
              rows: [...part.rows], ...(index === 0 && graphView.events.length > 0 ? { graph: [...graphView.events] } : {}) }));
            const taken = new Set(entries.map((entry) => entry.anchor));
            settledTurnTools.set(turnSessionId, [...(settledTurnTools.get(turnSessionId) ?? [])
              .filter((entry) => !taken.has(entry.anchor)), ...entries]);
          }
        }
        visibleToolActivity = [];
        chatTurnActive = false;
        turnDelegationFailed = false;
        turnStep = undefined;
        steerJoinMarks = [];
        turnBlockAnchor = null;
        turnAbort = null;
        // TUI-STICKY-SCROLLBACK: a turn end (often a notice turn) never moves a scrolled view; the person's submit/End does.
        resetScroll('turn-end');
        // A mail turn marks its mail seen only once it answered; a turn that failed or was cancelled right away wakes again.
        wakeup?.noteTurnFinished(turnResponded);
        // B1-C seen only after an answered turn (seat-mail notices too) — a failed turn requeues once, never «seen».
        // C3: the adapter settles by the real outcome (cancelled/stopped = at once · failed = back-off) — D10.
        if (remoteMail) {
          const [facts] = await Promise.all([
            remoteMail.rest({ op: 'queue', ids: queuedMailIds() }).catch(hqRestError),
            turnResponded ? refreshHqGates('check-gates') : undefined,
          ]);
          hqQueueFacts = (facts as QueueFacts | undefined) ?? null;
        }
        try {
          if (seatMailAdapter) seatMailWatcher.noteTurnFinished(turnResponded, doorOutcomeOf(doorTurnKind));
          else seatMailWatcher.noteTurnFinished(turnResponded);
        } finally { hqQueueFacts = null; }
        seatMailBusBridge?.turnEnded(doorOutcomeOf(doorTurnKind)); // INBOX-1E-A — failed → bus back-off · responded → done
        if (noticeTurn) {
          const finishNotice = noticeTurn.finish;
          const noticeTurnOk = outcome.kind === 'completed';
          void finishNotice(noticeTurnOk).catch(() => { /* a receipt never blocks the turn end */ });
        }
        // Only a person's own turn can give its text back; an internal turn (banner) never touches the prompt.
        settle(banner === undefined ? { text: turnText, responded: turnResponded } : undefined);
        // TUI-GOAL-INTERIM-QUIET 관측 — 그리기 계획(log-view 와 같은 함수)의 접힘 수가 바뀐 턴 끝에 한 줄.
        try {
          const shown = countInterimDisplay(planInterimDisplay(messages));
          if (shown.folded !== interimFoldedShown) {
            interimFoldedShown = shown.folded;
            debug.log('tui.goal-interim', 'folded', { surface: 'next', ...shown });
          }
        } catch { /* fail-soft: 관측은 턴 정리를 막지 않는다 */ }
        // A finished plan closes its mail item whatever the auto-continue decision is below (a queued input or a draft makes that yield).
        try {
          if (seatPlanLink?.turnEnded(planChainNotice, outcome.kind === 'completed', outcome.planOutcome) && queue.count > 0) injectKey(queueWake);
        } catch { /* plan bookkeeping never blocks a turn end */ }
        // QUEUE-FINISH-FIRST — ordinary (P1/P2) mail no longer makes the turn end «yield»: the continuation is judged
        // first, and the mail waits (held · peeked) while the work stays open. A person's line / P0 still yields.
        const holdableQueued = queuedForFinishFirst().filter((item) => item.kind === 'notice' && item.passive !== true
          && (finishFirst.classify(item) === 'P1' || finishFirst.classify(item) === 'P2')).length;
        const idleDraftMayYield = humanFirstDetail({ draft: () => input.editor.text, unreadKeys: tuiPendingKeyCount,
          lastHumanKeyAt: draftLastHumanKeyAt, now: Date.now, lastHumanTurnKeyAt: () => humanTurnKeyAt }) === null;
        const auto = decideNextTuiAutoContinue(outcome, Math.max(0, queue.autoDispatchCount - holdableQueued), input.editor.text, idleDraftMayYield);
        let continuationOpenedAtEnd = false;
        let requirementPending = false;
        let waitingReplyTo: number[] = [];
        if (goalContinue && auto === 'complete') {
          try {
            goalContinue.reconcileBlockedTurn?.({
              lines: dashboardRuntime.replyLinesOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart),
              failed: outcome.kind === 'failed',
              ...(outcome.planOutcome ? { plan: outcome.planOutcome } : {}),
              rows: dashboardRuntime.rowsOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart),
              goalComplete: true,
            });
          } catch { /* banner reconciliation never blocks turn settlement */ }
          goalContinue.noteGoalCompleted();
        }
        if (goalContinue && auto === 'yield') {
          try {
            goalContinue.reconcileBlockedTurn?.({
              lines: dashboardRuntime.replyLinesOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart),
              failed: outcome.kind === 'failed',
              ...(outcome.planOutcome ? { plan: outcome.planOutcome } : {}),
              rows: dashboardRuntime.rowsOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart),
            });
          } catch { /* banner reconciliation never blocks turn settlement */ }
          debug.log('tui.proactive', 'yield-user-input', { queued: queue.count, bufferedChars: input.editor.text.length });
        }
        // RESOURCE-OPT-HOURLY: every turn end (yield or not) records which matching-table rows this turn closed.
        try { resourceOptGate?.noteTurnEnded({ lines: dashboardRuntime.replyLinesOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart),
          rows: dashboardRuntime.rowsOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart) }); } catch { /* the gate never blocks a turn end */ }
        const settleTurn = async (): Promise<void> => {
              if (!(auto === 'check' && goalContinue && wakeup)) return;
              // One branch: the goal controller is created with the wakeup door, so it is always here.
              // Self-pull runs in this same branch only when goalContinue.check() opened nothing.
              try {
                goalContinue.noteTurnEnded({ lines: dashboardRuntime.replyLinesOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart), failed: outcome.kind === 'failed', ...(outcome.goalStopReason ? { stopReason: outcome.goalStopReason } : {}), ...(outcome.planOutcome ? { plan: outcome.planOutcome } : {}), ...(outcome.processWait ? { processWait: outcome.processWait } : {}),
                  rows: dashboardRuntime.rowsOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart) });
                const settled = await settleSeatPullTurnEnd({
                  auto,
                  goal: {
                    check: () => {
                      try { const r = goalContinue!.check(); if (r.opened) continuationOpenedAtEnd = true; return r; }
                      catch { return { opened: true, reason: 'goal-check-threw' }; }
                    },
                  },
                  pull: async () => {
                    // OP-REQUIREMENT-LOOP: open OP requirements get one continuation turn before self-pull.
                    const pullSeat = detectSeat(process.cwd())?.seat ?? null;
                    // RESOURCE-OPT-HOURLY: an assignment table with open rows reopens the turn before anything else is pulled.
                    if (isOpFaceSeat(pullSeat) && resourceOptGate) {
                      try {
                        if (resourceOptGate.check().opened) { continuationOpenedAtEnd = true; return { pulled: false, skipped: 'goal-opened' as const, hook: seatSelfPull }; }
                      } catch (error) { debug.log('resource', 'gate-check-failed', { error: String(error).slice(0, 200) }); }
                    }
                    if (isOpFaceSeat(pullSeat)) {
                      try {
                        const { runRequirementTurnEnd } = await import('../op-requirements/turn-end.js');
                        const req = await runRequirementTurnEnd({ seat: pullSeat, humanTurn: from?.kind === 'human' ? { turnId: turnRunId, text: turnText } : null,
                          startTurnIfIdle: (text, opts) => startContinuationTurn(text, opts), notify: (line) => { pushNotice(line); render(); } });
                        requirementPending = req.pending === true;
                        waitingReplyTo = req.waitingReplyTo ?? [];
                        if (req.opened) continuationOpenedAtEnd = true;
                        if (req.opened) return { pulled: false, skipped: 'goal-opened' as const, hook: seatSelfPull };
                      } catch (error) { debug.log('op.requirements', 'turn-end-failed', { error: String(error).slice(0, 200) }); }
                    }
                    return pullSeatAfterGoal({
                    goal: null,
                    startTurnIfIdle: (text, opts) => wakeup!.gate.startTurnIfIdle(text, opts),
                    seat: pullSeat,
                    queueCount: queue.count,
                    draftLength: input.editor.text.length,
                    readUnread: readUnreadSummary,
                    hook: seatSelfPull,
                    startTurnIfIdleForHook: (text, opts) => wakeup!.gate.startTurnIfIdle(text, opts),
                  });
                  },
                });
                if (settled) seatSelfPull = settled.hook;
              } catch { /* a goal check or a pull never blocks turn settlement */ }
        };
        // Stay busy through settle. A sidetab switch requested in that window stays
        // pending (switchSession sees busy) and runs only after this release.
        try {
          await releaseBusyAfterSettle({
            settle: async () => {
              // QUEUE-FINISH-FIRST — work-in-progress for this turn end; recorded before release opens the door.
              try { await settleTurn(); } finally {
                const armed = goalContinue?.isArmed() === true;
                finishFirst.noteTurnEnd({ workInProgress: auto === 'check' && (armed || continuationOpenedAtEnd || requirementPending),
                  waitingReplyTo: [...waitingReplyTo, ...(await armedMailReplyWaits())] });
                // SESSION-AUTOPILOT — never just stop: no continuation opened and no wake scheduled → arm one (cadence).
                autopilotTurnEnded({ from, failed: outcome.kind === 'failed', startedAt: turnStartedWallAt,
                  ...(outcome.kind === 'failed' ? { failureSig: String(outcome.error ?? outcome.goalStopReason ?? 'failed') } : {}),
                  fingerprint: (() => { try { return dashboardRuntime.replyLinesOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart).join('\n'); } catch { return ''; } })(),
                  openWork: armed || requirementPending, continuationOpened: continuationOpenedAtEnd,
                  stateChanged: (() => { try { return dashboardRuntime.turnMadeProgress(dashboardRuntime.rowsOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart)); } catch { return true; } })(),
                  // AUTOPILOT-GOAL-CLEARING — what the turn cost the goal (tokens · tool signatures) and whether it waits on replies.
                  tokens: (measuredUsage?.inputTokens ?? 0) + (measuredUsage?.outputTokens ?? 0),
                  toolSigs: (() => { try { return dashboardRuntime.rowsOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart)
                    .filter((m) => m.role === 'tool' && m.toolName).map((m) => `${m.toolName}:${(JSON.stringify(m.toolArgs ?? null) ?? '').slice(0, 200)}`); } catch { return []; } })(),
                  waitingOn: waitingReplyTo.length,
                  // AUTOPILOT-GOAL-DRIVE — the model's own ScheduleWakeup in this turn (tool row · delaySeconds), not its prose.
                  ...(() => { try { const ms = modelWakeDelayMs(dashboardRuntime.rowsOfThisTurn(messages, outcome.compacted ? 'after-last-user' : messagesAtTurnStart)); return ms === undefined ? {} : { modelWakeInMs: ms }; } catch { return {}; } })() });
                // QUEUE-P1-3MIN — the P1 turn is over: the paused work resumes right after release (retries while busy).
                if (finishFirst.resumePending()) { const timer = setTimeout(() => { resumePausedWork(); }, 50); (timer as { unref?: () => void }).unref?.(); }
              }
            },
            pendingSwitch: () => pendingSidetabSwitch,
            queueCount: () => queue.count,
            release: () => {
              setBusy(false);
              // OBSERVE-TURN-EVENT-LIFECYCLE — 한가 복귀: 남은 대기가 있으면 턴 끝 노크(self-pull) 가 곧 연다.
              try { emitTurnLife('turn-life:idle', { queued: queue.count, nextDoor: queue.count > 0 ? 'self-pull' : 'none' }); } catch { /* observability is fail-open */ }
            },
            applySwitch: async (sessionId) => { await switchSidetabSession(sessionId); },
            wakeQueue: () => { idleWakeDoor.knock('self-pull'); },
          });
        } finally {
          pendingSidetabSwitch = null;
          try {
            render();
          } finally {
            // Publish idle only after the canonical history has replaced the stream preview
            // on screen. External PTY observers use this edge as their capture boundary.
            reportTuiTurn('idle');
          }
        }
      },
    });
    turnAbort = turn.controller;
    turnDone = turn.done.then(() => {});
  };

  if (sidetabOpen) {
    sidetabApi = await import('./sidetab/list.js');
    sidetabRows = sidetabApi.loadSidetabRows(getSidetabViewMode() === 'all', undefined, sidetabScope());
    // The side list is remembered as open across sessions, so this branch is the COMMON start: the els rows (this host's
    // panes, ⇄herdr, registered hosts) must be read here too, not only after a toggle.
    sidetabIdleGate.reset();
    void tickElsSidetab();
    sidetabRefreshTimer = setInterval(() => {
      if (!sidetabApi || !sidetabOpen) return;
      if (!sidetabIdleGate.shouldPoll(Date.now(), busy)) return;
      const changed = refreshSidetabRows();
      void tickElsSidetab();
      if (changed) render();
    }, 1_000);
  }
  // Load the route table before accepting Enter so the first echo has no import wait.
  await loadNextTuiRouteRegistry();
  if (compactMode) initTuiPrimary();
  else initTui();
  const { installTuiStderrOwner } = await import('../surface/tui-stderr-owner.js');
  restoreTuiStderrOwner = installTuiStderrOwner((line) => {
    pushInternalNotice(`[stderr] ${line}`);
    render();
  });
  restoreCliStderrSink = setCliStderrSink(({ source, exitCode, raw }) => {
    // Keep the exact bytes in the normal debug log while rendering only failures through the
    // TUI-owned notice area. Writing the CLI stream to process.stderr would overwrite the prompt.
    debug.log('tui.cli-stderr', 'captured', {
      source,
      exitCode,
      text: raw.toString('utf8'),
      rawBase64: raw.toString('base64'),
      byteLength: raw.length,
    });
    if (exitCode !== 0) {
      const text = raw.toString('utf8').trim() || `${source} exited with rc=${exitCode}`;
      pushInternalNotice(`[${source} stderr · rc=${exitCode}] ${text}`);
      render();
    }
  });
  process.stdout.on('resize', render);
  // ELN-INPUT-API §2 — inside an els pane, machines put chips and text into this input line through the pane socket, person first.
  const elnInput = process.env.ELANOUS_ELS_PANE ? await import('./input-api/start.js').then((api) => api.startElnInputApi({
    tokens: atAttachmentTokens, registry: clipboardAttachments, nextOrdinal: () => ++atAttachmentOrdinal,
    editor: () => input.editor, setEditor: (next) => { input.setEditor(next); input.clearHistory(); },
    refreshAttachments: refreshVisibleContextAttachmentArea, submit: () => injectKey(syntheticEnterKey),
    setStatus: (text) => { status = text; }, render, lastPersonKeyAt: tuiLastHumanKeyAt, turnRunning: () => busy,
    panelOpen: () => Boolean(shellApproval.active() || harnessAskUser.active()),
  }), () => null) : null;
  let simWatchTimer: ReturnType<typeof setInterval> | null = null;
  const startCompaction = (compactSessionId: string, trigger?: import('./input-lag-repair.js').LagTrigger): void => {
    let compactStatus: string | null = null;
    setBusy(true);
    // OBSERVE-TURN-EVENT-LIFECYCLE — 채팅 턴 밖의 busy(압축): internal 문 관측.
    try { emitTurnLife('turn-life:turn-start', { door: 'internal', turnSessionId: compactSessionId, eventId: compactSessionId, source: trigger === undefined ? 'slash:compact' : 'input-lag:compact' }); } catch { /* observability is fail-open */ } // 출처: TC #92565 — eventId = turnSessionId
    status = 'Compacting';
    turnAbort = null;
    turnDone = (async () => {
      const { localChatModel } = await import('../tui-client/local-chat-turn.js');
      const modelId = localChatModel(compactSessionId);
      if (trigger !== undefined) return repairInputLag({ stateRoot: elanousStateRoot(), sessionId: compactSessionId, ...trigger, modelId });
      const { compactNextTuiSession } = await import('./slash/compact.js');
      return compactNextTuiSession(compactSessionId, { force: true, modelId });
    })()
      .then((outcome) => {
        if (tuiClosed || id !== compactSessionId) return;
        if (outcome.fired) compactStatus = outcome.status ?? 'Compacted';
        status = `${outcome.status ?? 'Compacted'} · Enter send`;
      })
      .catch((error: unknown) => {
        if (tuiClosed || id !== compactSessionId) return;
        status = `Compaction failed: ${safeStatusText(error instanceof Error ? error.message : String(error))}`;
      })
      .finally(() => {
        if (tuiClosed || id !== compactSessionId) {
          setBusy(false);
          return;
        }
        session = loadSession(compactSessionId);
        vanishReload ??= 'compact-reload';
        messages = compactStatus !== null
          ? displayAfterCompaction(compactSessionId, session?.messages, compactStatus)
          : displayAfterReload(compactSessionId, session?.messages, trigger === undefined ? 'manual-compact' : 'input-lag-compact');
        expandedToolBlocks.clear();
        setBusy(false);
        resetScroll('compaction');
        settle();
        render();
      });
    render();
  };
  try {
    {
      const { createNextTuiWakeup, setNextTuiWakeupTool } = await import('../tui-client/next-wakeup.js');
      const { turnPacingFromEnv } = await import('./input/internal-turn.js');
      const pacing = turnPacingFromEnv();
      const { setNextSidetabHandler, setNextSidetabIpcEnabled, setNextTuiPublishApprovalHandler, setNextTuiShellApprovalHandler, setNextTuiShellApprovalCancelHandler, setNextTuiHarnessAskUserHandler, setNextMemberBoardSessionSource, setNextRunShellCardHandler } = await import('../tui-client/local-chat-turn.js');
      setNextMemberBoardSessionSource(options.memberBoardSession ?? null);
      const { createNextSidetabHostHandler } = await import('./sidetab/nl-tool.js');
      setNextSidetabIpcEnabled(true);
      // The retro modules load here, in the same lazy block as the wake-up factory (nothing of it is on the boot path).
      const retroDep = await (async () => {
        const [{ createFileSeatRetroStateStore, parseSeatRetroIntervalMin, seatRetroStateFile }, { resolveSeatRetroSeat }] =
          await Promise.all([import('../seat/seat-retro.js'), import('../seat/seat-retro-seat.js')]);
        const seatName = resolveSeatRetroSeat(process.cwd());
        const intervalMin = parseSeatRetroIntervalMin(process.env.ELANOUS_SEAT_RETRO_INTERVAL_MIN);
        if (!seatName || intervalMin <= 0) return {};
        // OP-CEO-ALLOCATION-LOOP: the OP retro carries the runtime-built operating dashboard in its metrics slot (turn tail · cache-safe).
        const opDashboard = isOpFaceSeat(seatName) ? await import('../ops-dashboard/retro-wiring.js').then((m) => m.startOpDashboardRefresh()).catch(() => null) : null;
        try { return { retro: { seat: seatName, intervalMin, store: createFileSeatRetroStateStore(seatRetroStateFile(seatName)), ...(opDashboard ? { metrics: opDashboard.metrics } : {}) } }; }
        catch { return {}; }
      })();
      // OP-PULSE: the OP seat opens the pulse graph's brief (seat-state/OP/pulse/inbox.json) as one origin-'pulse' turn.
      const pulseDep = await (async () => {
        const { resolveSeatRetroSeat } = await import('../seat/seat-retro-seat.js');
        const seat = resolveSeatRetroSeat(process.cwd());
        if (!seat || !isOpFaceSeat(seat)) return {};
        const [{ join: joinPath }, { homedir }] = await Promise.all([import('node:path'), import('node:os')]);
        const dir = joinPath(process.env.ELANOUS_SEAT_STATE ?? joinPath(homedir(), 'elanous-hq', 'seat-state'), 'OP', 'pulse');
        return { pulse: { inboxPath: joinPath(dir, 'inbox.json'), consumedPath: joinPath(dir, 'inbox.consumed'), retroSeat: seat } };
      })();
      // TURN-CAPSULE-EVENTS R1(C4) — the scheduler's bus adapter (schedule-wakeup.ts:219) gets its production
      // source: late wakes now publish TurnEvents. No switch — always on. CC-2 will wire the first consumer
      // to this same bus handle.
      const turnEventBus = createTurnEventBus({ dedupe: noticeDedupe }); // INBOX-1D — the bus joins the same session judge.
  // INBOX-1E-A — seat mail rides the bus: arrival → publish · the turn that carries the msgIds → take · turn end → ack.
  seatMailBusBridge = createSeatMailBusBridge({ bus: turnEventBus });
      wakeup = createNextTuiWakeup({
        ...(seatQuietSeat ? { seat: seatQuietSeat } : {}),
        // POST-LAND-CORE-48337 ② — only the owning TUI uses the seat's wakeups.json (a passive tab keeps its own session file)
        passive: seatDrive.passive === true,
        ...(coordinator ? { seatStateRoot: process.env.ELANOUS_SEAT_STATE?.trim() || (await import('../loops/msg-wake.js')).resolveSeatStateRoot() } : {}),
        isTurnRunning: () => busy,
    turnLifeLog: emitTurnLife,
        ...(pacing ? { pacing } : {}),
        isInputForeground: isInternalWakeForeground,
        // C3: with one mail owner the watcher (1a) offers each msgId once; the mail-wake path (1b) folds (D9).
        enableSeatMailWake: seatMailAdapter === null,
        // Next's injected internal wake never replaces the editor. Only expose an idle draft as
        // empty to this gate; the actual text, cursor and paste state remain owned by the input.
        // Re-evaluate on every gate read so a new/unread key immediately restores human priority.
        getBufferText: () => internalWakeBuffer({ draft: () => input.editor.text, unreadKeys: tuiPendingKeyCount,
          lastHumanKeyAt: draftLastHumanKeyAt, now: Date.now, lastHumanTurnKeyAt: () => humanTurnKeyAt }),
        // IDLE-WITH-QUEUE — count a person's queued line, not queued notices.
        getQueuedCount: () => personQueuedCount(queuedForFinishFirst()),
        pendingKeyCount: tuiPendingKeyCount,
        requestYield: () => injectKey(internalWake),
        notify: (line) => { pushNotice(line); render(); },
        // TURN-CAPSULE-EVENTS R1(C4) — every scheduled/fired/cancelled wake lands on the turn-event bus.
        publishEvent: (event) => {
          turnEventBus.publish(event);
          if (!busy && event.dedupeKey.endsWith(':late')) entryDoor?.door.offer('event');
        },
        // WAKE-FOLD-IDEMPOTENT ③ — past-due wakes refused NotIdle for 10 min ride the next turn as one queued notice (never dropped).
        deliverQueued: (text) => { queue.enqueueNotice(text, 'work-pull', { occurredAt: Date.now() }); render(); return true; },
        // SEAT-ROLE-CARD device 2 — a seat's built-in self-retro (ELANOUS_SEAT_RETRO_INTERVAL_MIN, minutes; 0 = off).
        ...retroDep,
        ...pulseDep,
        // OP-INBOX-PULSE-BATCH — the pulse turn opened: the held OP batch goes at the next idle boundary.
        onPulseOpened: () => { finishFirst.notePulse(); },
        // OP-WAKE-COMMIT-BATCH (CEO 11-26) — on the OP seat a due self-wake joins the held batch (one pulse digest turn).
        ...(finishFirst.opBatch() ? { holdScheduledWake: (text: string) => { queue.enqueueNotice(text, 'scheduled-wake', { occurredAt: Date.now() }); render(); return true; } } : {}),
      });
      // ⭐ OP-CRON-PROMPTS O2 — TUI 재기동해도 예약 깨움이 살게 파일에 저장·시작 복원한다(대화가 바뀌면 다시 묶는다).
      const wakeupScheduler = wakeup.scheduler;
      wakeupBusConsumer = createWakeupBusConsumer({ bus: turnEventBus,
        wakeups: () => wakeupScheduler.list().map((entry) => ({ id: entry.id, fireCount: entry.fireCount, deliverBy: entry.dueAt + WAKEUP_DEFER_MAX_MS })),
        log: (event, data) => { try { emitTurnLife(`turn-life:${event}`, data); } catch { /* observability is fail-open */ } } });
      bindWakeupSession = wakeup.bindSession;
      bindWakeupSession(id);
      setNextTuiWakeupTool(wakeup.tool);
      // MAIL-ANTI-FLOOD F·G — a seat's self-wakes arm through this scheduler; coach notes (≤1 per 30 min) and the folded
      // digest ride the next turn as passive notices. Nothing here opens a turn as mail did.
      const feedSeat = detectSeat(process.cwd())?.seat ?? null;
      if (feedSeat) {
        divertedFeed = createSelfWakeCoachFeed({ seat: feedSeat,
          schedule: (reason, dueAtMs) => wakeupScheduler.schedule({ delaySeconds: Math.max(60, Math.round(((dueAtMs ?? 0) - Date.now()) / 1000)), reason }).ok,
          enqueuePassive: (line) => { queue.enqueueNotice(line, 'work-pull', { occurredAt: Date.now(), passive: true }); render(); },
          // OP-RETRO-STRUCTURAL — a graph retro (op-retro) opens ONE internal turn here, not a wake: the wake cap and the
          // late-wake fold swallowed OP's 18:xx·19:xx retros on 11-25. Refused (busy · typing · cap) = retried next tick.
          openRetroTurn: (prompt) => wakeup?.gate.startTurnIfIdle(prompt, { origin: 'retro', reason: 'graph retro (op-retro)' }).opened ?? false,
          // RAIL30 ② — a post G folded is still an arrival for the Q9 flood rule.
          // PROXY-LANE-P0-EXEMPT — queued proxy info posts become ONE digest mail row (every body) when this seat's turn starts.
          flushProxyDigest: () => withLedger((store) => (require('../msg/proxy-lane.js') as typeof import('../msg/proxy-lane.js'))
            .flushProxyDigest((row) => store.post(row, { dedupe: false }), feedSeat, (require('../msg/post-gate.js') as typeof import('../msg/post-gate.js')).divertedRootForStore(store.storePath))),
          ...(seatFloodMeter ? { onFoldedArrivals: (entries) => { seatFloodMeter.noteFolded(entries.map((e) => Date.parse(e.at)), Date.now()); } } : {}) });
        const surgeModule = require('../msg/seat-surge-live.js') as typeof import('../msg/seat-surge-live.js');
        let lastSurgeStatus = '';
        const surge = surgeModule.createSeatSurgeWatcher({
          seat: feedSeat,
          read: (now) => withLedger((store) => surgeModule.readSeatSurge(store, feedSeat, now)),
          coordinator: () => (require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js')).loadFederationLadder({ cwd: process.cwd() }).parentOf(feedSeat),
          selfCheck: (prompt) => startContinuationTurn(prompt, { origin: 'retro', reason: 'seat surge self-check' }).opened,
          notify: (to, body) => { withLedger((store) => store.post({ from: feedSeat, to, kind: 'notice', body, needsAck: false, door: 'seat-surge' })); return true; },
          status: (line) => { if (lastSurgeStatus !== line) { lastSurgeStatus = line; status = line; render(); } },
        });
        divertedFeedTick = setInterval(() => {
          // Give a pending pulse first refusal so an hourly retro can ride the same turn.
          try { wakeup?.pollPulse(); } catch (error) { debug.log('tui.pulse', 'poll-before-retro-failed', { error: String(error).slice(0, 160) }); }
          try { divertedFeed?.tick(); } catch { /* fail-open */ }
          try { surge.tick(); } catch (error) { debug.log('seat.surge', 'tick-failed', { error: String(error).slice(0, 160) }); }
        }, DIVERTED_FEED_TICK_MS);
      }
      // ELN-SEAT-APPROVAL-POLICY: an unattended seat auto-approves its allowlist and asks OP by mail for the rest (keyboard stays up).
      const approvalSeat = (() => { try { return detectSeatTui(process.cwd())?.seat ?? null; } catch { return null; } })();
      // APPROVAL-ONE-CARD-MANY-SURFACES: inside an els pane the keyboard prompt also opens one approval card (desktop · Telegram answer it once).
      const cardApprovalDecision = paneApprovalCardHandler({ local: reportedApprovalDecision, cancelLocal: (callId) => shellApproval.cancel(callId, 'host-cancelled'), setStatus: (line) => { status = line; render(); }, timeoutMs: options.shellApprovalTimeoutMs, seat: approvalSeat });
      setNextTuiShellApprovalHandler(approvalSeat === null ? cardApprovalDecision : createSeatApprovalHandler({
        seat: approvalSeat, local: cardApprovalDecision, cancelLocal: (callId) => shellApproval.cancel(callId, 'host-cancelled'),
        ...seatApprovalLedgerPorts(approvalSeat, { log: (event, data) => { try { debug.log('seat.approval', event, data, { level: 'warn' }); } catch { /* fail-open */ } } }),
        setStatus: (line) => { status = line; render(); },
        log: (event, data) => { try { debug.log('seat.approval', event, data, event.endsWith('-failed') ? { level: 'warn' } : undefined); } catch { /* fail-open */ } },
      }));
      setNextRunShellCardHandler((command, callId) => reportedApprovalDecision(command, callId, 'bash'));
      setNextTuiPublishApprovalHandler(publishApproval.begin);
      setNextTuiShellApprovalCancelHandler((callId, reason) => {
        if (!publishApproval.cancel(callId)) shellApproval.cancel(callId, reason);
      });
      setNextTuiHarnessAskUserHandler(harnessAskUser.begin, harnessAskUser.cancel);
      setNextSidetabHandler(createNextSidetabHostHandler({
        rows: async () => { if (!sidetabApi) sidetabApi = await import('./sidetab/list.js'); refreshSidetabRows(); return sidetabRows; },
        selected: () => sidetabSelected,
        switchSession: async (row) => {
          if (toggleWorkspaceRow(row)) { render(); return { ok: true, action: 'expand', target: row.id }; }
          if (!row.sessionId) return { error: '전환할 TUI 세션 id가 없습니다' };
          const index = sidetabRows.findIndex((item) => item.id === row.id);
          if (index < 0) return { error: '세션 목록이 갱신되어 전환을 취소했습니다' };
          if (busy) {
            sidetabSelected = index;
            pendingSidetabSwitch = row.sessionId;
            return { ok: true, action: 'switch', target: row.id, scheduled: 'after-turn' };
          }
          sidetabSelected = index;
          await switchSidetabSession(row.sessionId, row.ptyId);
          render();
          return { ok: true, action: 'switch', target: row.id };
        },
        attach: async (row) => {
          if (toggleWorkspaceRow(row)) { render(); return { ok: true, action: 'expand', target: row.id }; }
          await ensureSidetabAttachments();
          const ok = sidetabAttachments!.select(row);
          render();
          return { ok, action: 'attach', target: row.id };
        },
        detach: () => { if (sidetabAttachments?.hasRemoteView()) sidetabAttachments.showMain(); else if (sidetabAttachments?.hasModal()) { sidetabAttachments.handleKey({ name: '\\', ctrl: true, shift: false, raw: '' }); sidetabAttachments.handleKey({ name: 'd', ctrl: false, shift: false, raw: 'd' }); } render(); return { ok: true, action: 'detach' }; },
        spawn: async (character) => { await ensureSidetabAttachments(); const ok = sidetabAttachments!.spawn(character); refreshSidetabRows(); render(); return { ok, action: 'new', character }; },
        runMission: async (agent, mission) => { await ensureSidetabAttachments(); const result = await sidetabAttachments!.runMission(agent, mission); refreshSidetabRows(); render(); return result; },
        runMissionPair: async (agent, mission, parallelMission) => { await ensureSidetabAttachments(); const result = await sidetabAttachments!.runMissionPair(agent, mission, parallelMission); refreshSidetabRows(); render(); return result; },
        kill: async (row) => { await ensureSidetabAttachments(); const ok = sidetabAttachments!.kill(row); refreshSidetabRows(); render(); return { ok, action: 'kill', target: row.id }; },
        // The mission runs without holding the turn; its arrival is announced in the transcript.
        onMissionSettled: (info) => {
          const line = missionArrivalText(info);
          // Turn-independent: a transcript marker survives the activity reset of whatever turn is running.
          if (!addTranscriptMarker(turnEndMarkers, id ?? '', messages.length, line)) activity.push(line);
          status = info.ok ? '미션 결과 도착' : '미션 실패';
          refreshSidetabRows();
          render();
        },
      }));
      autopilotRhythm = 'retro' in retroDep;
      await startAutopilot();
      goalContinue = dashboardRuntime.createGoalContinue({
        // QUEUE-FINISH-FIRST — the continuation carries the held-mail peek and related mail (startContinuationTurn).
        startTurnIfIdle: (text, opts) => startContinuationTurn(text, opts),
        // SEAT-GOAL-CONTINUE-SWITCH — the env switch (harness child · ELANOUS_TUI_GOAL_CONTINUE) ⊕ the seat policy (off by default on seats).
        isEnabled: () => dashboardRuntime.isGoalContinueEnabledByEnv() && seatGoalContinueEnabled(seatQuietPolicy(), seatQuietSeat),
        notify: (line) => { pushNotice(line); render(); },
        // SEAT-STATE-ENUM: the block goes to els as a code (BLOCKED + one reason), never as the notice sentence.
        onBlocked: (reason, detail, text, cause) => { agentEvents.blocked(reason, detail); needsHuman.blocked(reason, text || detail, cause); },
        // NEED-HUMAN chain & ELN-BLOCKED-BANNER-STALE: the plan moved again or the blocked cause re-verified cleanly →
        // clear the ✋ mark, stop the escalation ladder, and remove the stale «⏸ Blocked … a person is needed» TUI banner.
        onUnblocked: (info) => {
          agentEvents.resume();
          needsHuman.resumed();
          const bannerRemoved = clearBlockedNotices(info?.causeKey, info?.bannerLine);
          debug.log('tui.blocked-banner', 'unblocked-applied', {
            causeKey: info?.causeKey ?? null,
            resolution: info?.resolution ?? null,
            resolvedTools: info?.resolvedTools ?? [],
            bannerRemoved,
          });
        },
        // GOAL-BLOCK-NOT-HUMAN ⊕ HAND-PULL-ON-BLOCK (rail 31) — a hand's blocked/waiting plan = its cell waits on another seat:
        // no ✋; the runtime opens one internal turn (block the cell · `eln work next`), at most once per 10 min.
        ...handBlockPullDeps(),
        planNudge: true,
        // AUTOPILOT-GOAL-CONTINUE-CAP: under AUTO the stop is «3 continuations without progress», never a count.
        autopilotActive: () => autopilot?.isActive() === true,
        // The gate only parks the turn. Watch until this loop takes it; otherwise withdraw and say stop.
        confirmSeatCapTurnStarted: (turnId) => wakeup!.confirmSeatCapTurnStarted(turnId),
      });
      // RESOURCE-OPT-HOURLY (OP trace 11-25 L1) — every hour at :05 and on demand (`eln resource optimize --now`), the HQ
      // coordinator gets an assignment turn whose prompt is the ledger-built matching table; the gate reopens it until
      // each row has an action or a reject reason. SCHEDULER-TO-GRAPH-RUNNER (#38363) is not on main → TUI system turn.
      if (isOpFaceSeat(detectSeat(process.cwd())?.seat) && !process.env.ELANOUS_HARNESS_ROLE?.trim()) {
        try {
          const [{ createAssignmentGate }, { createResourceOptScheduler }, { gatherMatchingTable, takePendingTable, watchResourceOptTrigger }] = await Promise.all([
            import('../resource-opt/assignment-gate.js'), import('../resource-opt/scheduler.js'), import('../resource-opt/gather.js')]);
          const roLog = (event: string, data: Record<string, unknown>): void => { try { debug.log('resource', event, data); } catch { /* fail-open */ } };
          resourceOptGate = createAssignmentGate({ startTurnIfIdle: (text, opts) => startContinuationTurn(text, opts), notify: (line) => { pushNotice(line); render(); }, log: roLog });
          const roGate = resourceOptGate;
          const roDoor = wakeup;
          // RESOURCE-OPT-STEWARD (SIM-STEWARD-AB-1125 FU 7·8·9) — every 10 min ⊕ seat-idle events: the steward assigns via
          // `eln seat assign` and mails routine pregate/judge requests; only its refused rows open OP's turn. SeatAssign not
          // installed → the full-table hourly turn above (fail-safe).
          const [{ createSteward }, { liveStewardAssign, liveStewardDeskSubmit, liveStewardRequests, msgStoreSentLookup }, { watchSeatIdle }] = await Promise.all([
            import('../resource-opt/steward.js'), import('../resource-opt/steward-live.js'), import('../resource-opt/seat-idle-trigger.js')]);
          const steward = createSteward({ build: (refused) => gatherMatchingTable({ seat: 'OP', refused }), assign: liveStewardAssign(),
            // RESOURCE-STEWARD-REQUEST-DEDUPE — the ledger (not this process's memory) decides whether a request was already sent.
            ...liveStewardRequests((mail) => withLedger((store) => store.append(mail)), 'OP', {}, {
              sent: msgStoreSentLookup((sql, args) => withLedger((store) => store.db.query(sql).all(...(args as (string | number)[])) as unknown[])), log: roLog },
              // PREGATE-RESUBMIT-ORPHAN-HEAD — pregate rows go to the gate desk (mail only when the desk refuses).
              liveStewardDeskSubmit()), log: roLog });
          const roScheduler = createResourceOptScheduler({ gate: roGate, gather: async () => takePendingTable() ?? gatherMatchingTable({ seat: 'OP' }), steward,
            startTurnIfIdle: (text, opts) => roDoor.gate.startTurnIfIdle(text, opts), notify: (line) => { pushNotice(line); render(); }, log: roLog });
          roScheduler.start();
          watchResourceOptTrigger(() => { void roScheduler.runNow('on-demand'); });
          watchSeatIdle((seat, since) => { if (seat !== 'OP') roScheduler.noteSeatIdle(seat, since); });
        } catch (error) { debug.log('resource', 'mount-failed', { error: String(error).slice(0, 200) }); }
      } else if (!process.env.ELANOUS_HARNESS_ROLE?.trim()) {
        const idleSeat = detectSeat(process.cwd())?.seat;
        if (idleSeat) {
          try { const { createSeatIdleSignal } = await import('../resource-opt/seat-idle-trigger.js'); seatIdleSignal = createSeatIdleSignal(idleSeat); }
          catch (error) { debug.log('resource', 'seat-idle-signal-failed', { error: String(error).slice(0, 200) }); }
        }
      }
    }
    render();
    let simWatchOffset = 0;
    const seenSimWatchEventIds = new Set<string>();
    const legacySimMessageCounts = new Map<string, number>();
    for (const message of messages) {
      if (message.role !== 'assistant' || typeof message.content !== 'string' || !message.content.startsWith('SIM · ')) continue;
      const eventId = message.content.slice('SIM · '.length).split(' · ', 1)[0] ?? '';
      if (eventId.startsWith('[')) legacySimMessageCounts.set(message.content, (legacySimMessageCounts.get(message.content) ?? 0) + 1);
      else if (eventId) seenSimWatchEventIds.add(eventId);
    }
    simWatchTimer = simWorld ? setInterval(() => {
      try {
        const batch = simWorldWatch!.readSimWorldWatchEvents(simWorld, simWatchOffset);
        simWatchOffset = batch.offset;
        let appended = false;
        for (const event of batch.events) {
          if (seenSimWatchEventIds.has(event.id)) continue;
          if (event.id.startsWith('legacy:')) {
            const legacyContents = [
              `SIM · [${event.at}] ${event.runId} · ${event.event} · ${event.verdict}`,
              ...(event.sequence ? [`SIM · [${event.at}] ${event.runId}#${event.sequence} · ${event.event} · ${event.verdict}`] : []),
            ];
            const legacy = legacyContents.find((content) => (legacySimMessageCounts.get(content) ?? 0) > 0);
            if (legacy) {
              const count = legacySimMessageCounts.get(legacy)!;
              if (count === 1) legacySimMessageCounts.delete(legacy); else legacySimMessageCounts.set(legacy, count - 1);
              continue;
            }
          }
          const content = `SIM · ${event.id} · ${simWorldWatch!.renderSimWorldWatchEvent(event)}`;
          appendMessage(id!, { role: 'assistant', content, ts: event.at });
          seenSimWatchEventIds.add(event.id);
          appended = true;
        }
        if (!appended) return;
        session = loadSession(id!);
        vanishReload ??= 'session-reload';
        messages = displayAfterReload(id!, session?.messages, 'sim-watch');
        render();
      } catch (error) {
        if (simWatchTimer !== null) clearInterval(simWatchTimer);
        simWatchTimer = null;
        status = 'SIM 관측 감시 중단';
        pushNotice(safeStatusText(error instanceof Error ? error.message : String(error)));
        render();
      }
    }, 250) : null;
    // NEXT-TUI-DIFF-RENDER (2/2): the first frame is painted; warm the chat child now (first answer ~1.8 s sooner).
    if (id) {
      const warmId = id;
      void import('../tui-client/local-chat-turn.js').then((module) => {
        if (!tuiClosed && id === warmId && typeof module.warmLocalChatSession === 'function') module.warmLocalChatSession(warmId);
      }).catch(() => { /* the first turn spawns as before */ });
    }
    // Raw mode is on and the loop is about to read (injectKey is a no-op before raw mode): items queued during boot —
    // the seat plan's restored active item, mail absorbed at boot — are woken here instead of waiting for a person to
    // type. Inside this try, so the finally always clears the interval.
    terminalAgentStatus.open();
    queueIdleWatchdog.kick('boot');
    queueIdleTimer = setInterval(() => {
      queueIdleWatchdog.tick();
      if (!busy && !tuiClosed && id && queue.count === 0 && isInternalWakeForeground()
        && !editingQueuedItem && !tuiPendingKeyCount() && Date.now() - tuiLastHumanKeyAt() >= 1_000) {
        const trigger = inputLagRepair.claim(id);
        if (trigger) startCompaction(id, trigger);
      }
      // QUEUE-FINISH-FIRST — a held item past its wait limit (P1 10 min · P2 20 min) or a closed coalescing window wakes the door.
      if (!busy && finishFirst.heldCount() > 0 && finishFirst.releaseDue(queuedForFinishFirst())) injectKey(queueWake);
    }, QUEUE_IDLE_TICK_MS);
    while (true) {
      const replayed = replay.shift();
      const rawKey = replayed ?? await readKey();
      // Recheck at consumption: a person may have typed while the timeout was queued.
      if (rawKey === parkKey) {
        if (!park || !id || !quietHand()) continue;
        try { park.save(id); }
        catch (error) { debug.log('seat.drive', 'park-save-failed', { hand, error: String(error) }); continue; }
        debug.log('seat.drive', 'idle-park', { hand, sessionId: id });
        break;
      }
      if (rawKey === passiveTimeoutKey && passiveIdle) {
        if (busy) continue; // turn completion rearms the timer
        if (input.editor.text.length || interviewDraftText() || restoreDraft || editingQueuedItem
          || tuiPendingKeyCount() || Date.now() - tuiLastHumanKeyAt() < passiveIdle.ms) {
          passiveIdle.turn(false);
          continue;
        }
        debug.log('seat.drive', 'passive-idle-exit', { seat: seatDrive.seat });
        break;
      }
      // A pasted image path («/tmp/clip.png» · «@/tmp/clip.png» · a quoted Finder path) attaches as an image,
      // the same token contract as a clipboard image (ported from the classic TUI's pasteImagePath hook).
      if (rawKey.name === 'paste' && typeof rawKey.paste === 'string' && focus === 'input'
        && await attachPastedImagePath(rawKey.paste)) {
        render();
        continue;
      }
      // TUI-PASTE-ECHO — 긴 붙여넣기는 입력창에 자리표시 한 덩어리로(제출 때 원문으로 되돌린다).
      let key: Key = input.foldKey(rawKey);
      // Ctrl+V shares classic's image-first, text-fallback contract; bracketed file/path paste remains unchanged.
      if (key.ctrl && (key.name === 'v' || key.name === 'V' || key.name === 'ㅍ') && focus === 'input') {
        const pasted = await readClipboardPaste({
          hasImage: hasClipboardImage,
          attachImage: async () => {
            const registered = await registerClipboardImageAttachment(clipboardAttachments);
            if (!registered) return null;
            const { attachment, isNew } = registered;
            atAttachmentTokens.set(attachment.token, attachment.sourcePath);
            await refreshVisibleContextAttachmentArea();
            debug.log('tui.paste', 'image-attached', {
              surface: 'next', filename: attachment.filename, reused: !isNew,
            });
            return `${attachment.token} `;
          },
          readText: readClipboardText,
        });
        if (pasted.kind === 'image') {
          input.setEditor(inlineEditorInsert(input.editor, pasted.value));
          input.clearHistory();
          render();
          continue;
        }
        const clip = pasted.kind === 'text' ? pasted.text : null;
        debug.log('tui.paste', 'clipboard-read', {
          surface: 'next', chars: clip?.length ?? 0, image: pasted.imageDetected,
        });
        if (clip && await attachPastedImagePath(clip)) {
          render();
          continue;
        }
        if (!clip) {
          status = pasted.imageDetected
            ? '클립보드 이미지를 첨부하지 못했습니다 · 다시 시도'
            : '클립보드에 붙여넣을 글이 없습니다 · Enter 전송';
          render();
          continue;
        }
        key = { name: 'paste', ctrl: false, shift: false, raw: '', paste: input.foldPaste(clip) };
      }
      if (key === seatStopKey) {
        // quit/migrate arrive after the turn ended; force already aborted it. Same exit as Ctrl+Q from here on.
        await turnDone;
        break;
      }
      // A physical quit wins before queueWake/internalWake and before any automatic turn door.
      // The input parser rejects synthetic quit bytes; no queued notice can postpone this branch.
      if (key.ctrl && key.name === 'q') {
        humanQuitRequested = true;
        turnAbort?.abort('human quit');
        debug.log('seat.steer.preempt', 'human-quit', { queued: queue.count, busy });
        break;
      }
      // JUD #38658 ⓑ: a stop is decided — no new turn; queued items stay queued (the next seat body gets them).
      if ((key === queueWake || key === internalWake) && seatStopRef.current && !seatStopRef.current.allowsNewTurn()) {
        if (key === internalWake) wakeup?.gate.port.declined?.('seat-stopping');
        debug.log('seat-stop', 'turn-held', { source: key === queueWake ? 'queue' : 'internal', queued: queue.count });
        render();
        continue;
      }
      // ELN-QUEUE-PANEL-CTRLC-RACE (2026-11-23 r2): same rule as the seat-stop hold above — with the queue panel
      // open the person is managing the queue, so every knock that uses this key (the settle's resubmit, the queue's
      // turn-end door #38590, the idle watchdog's stall wake) is consumed without knocking the door. The watchdog
      // retries after the panel closes, and the settle's «응답 중단됨 · 큐 N건은 패널에 남음» stays on screen.
      if (key === queueWake && queuePanel) {
        debug.log('tui.next', 'queue-wake-held-by-panel', { queued: queue.count });
        render();
        continue;
      }
      if (key === queueWake && editingQueuedItem) {
        debug.log('tui.next', 'queue-wake-held-by-edit', { editingId: editingQueuedItem.id, queued: queue.count });
        render();
        continue;
      }
      if (key === queueWake) {
        if (options.queueWakeBarrierForTest) {
          const seen: QueueWakeBarrierState = { busy, queued: queue.count, pendingKeys: tuiPendingKeyCount(),
            draftChars: input.editor.text.length, door: entryDoor ? entryDoor.door.state() : 'off' };
          try { emitTurnLife('turn-life:queue-wake-seen', { ...seen }); } catch { /* observability is fail-open */ }
          await options.queueWakeBarrierForTest(seen);
        }
        if (!busy) entryDoor?.door.offer('event');
        else debug.log('queue', 'wake-while-busy', { queued: queue.count }); // the turn end knocks again; the watchdog backs it
        // OBSERVE-TURN-EVENT-LIFECYCLE — 바쁜 문 노크(감시개 재시도 등): 알림은 대기한다.
        if (busy) { try { emitTurnLife('turn-life:event-while-busy', { source: 'queue', action: 'wait' }); } catch { /* observability is fail-open */ } }
        render();
        continue;
      }
      if (key === internalWake) {
        // The door rechecks focus and human input after the yield key reaches this loop.
        // CAPSULE-C2 (flag on): an internal turn takes the door first; refused (busy) → the gate withdraws it, never two turns.
        const doorHold = entryDoor && wakeup?.gate.pendingTurnId() ? entryDoor.reserveAuto() : undefined;
        if (doorHold === null) {
          wakeup?.gate.port.declined?.('door-busy');
          render();
          continue;
        }
        const request = wakeup?.takePendingIfIdle(false);
        // OBSERVE-TURN-EVENT-LIFECYCLE — 꺼낸 내부 턴의 문 라벨(startChatTurn 관측이 텍스트로 대조해 읽는다).
        if (request !== null) turnStartLabel = { door: 'internal', text: request.input, source: request.origin, itemId: request.turnId, eventId: request.turnId }; // 출처: TC #92565 — itemId = eventId = turnId
        if (!request && doorHold) entryDoor?.releaseIfUnstarted(doorHold);
        // A calm English line (turn limit · next step · remaining plan · scheduled …), not the internal origin name.
        // MSG-SOURCE-HIERARCHY: a turn that delivers another seat's mail says that seat («⇢ OP · request · due 14:00 · #id»).
        if (request) startInternalTurnWithWakeAck(request,
          () => startChatTurn(request.input, request.from ? agentTurnBanner(request.from) : continueBanner(request.origin, request.reason),
            request.from ?? { kind: 'system', origin: request.origin }, request.workReferences),
          (turnId, started) => wakeup?.confirmPendingTurn(turnId, started));
        render();
        continue;
      }
      if (!replayed) {
        const step = mouseResidue.accept(key, Date.now());
        if (step.kind === 'hold') {
          // A held character must not wait for the next keystroke to appear.
          if (residueTimer !== null) clearTimeout(residueTimer);
          residueTimer = setTimeout(() => {
            residueTimer = null;
            injectKey(residueWake);
          }, MOUSE_RESIDUE_WINDOW_MS);
          continue;
        }
        if (residueTimer !== null) clearTimeout(residueTimer);
        residueTimer = null;
        if (step.kind === 'release') {
          replay.push(...step.keys.filter((held) => held !== residueWake));
          continue;
        }
        if (step.kind === 'mouse') {
          // The ESC that led this report already ran as Escape; undo its prompt effect.
          // An aborted turn cannot be undone, so its "cancelling" status stays truthful.
          if (escapeSnapshot && !escapeSnapshot.busy) {
            input.setEditor(escapeSnapshot.editor);
            status = escapeSnapshot.status;
            focus = escapeSnapshot.focus;
          }
          escapeSnapshot = null;
          if (step.wheel) applyWheel(step.wheel);
          render();
          continue;
        }
        if (key === residueWake) continue;
        if (key.name === 'escape' && key.raw === '\x1b') {
          escapeSnapshot = { editor: input.editor, status, focus, busy };
          mouseResidue.arm(Date.now());
        } else {
          escapeSnapshot = null;
        }
      }
      if (welcomePending) welcomePending = false;
      if (sidetabChordPending) {
        sidetabChordPending = false;
        if (sidetabChordTimer !== null) clearTimeout(sidetabChordTimer);
        sidetabChordTimer = null;
        if (key.name === 'up' || key.name === 'down') {
          if (!sidetabApi) sidetabApi = await import('./sidetab/list.js');
          refreshSidetabRows();
          if (sidetabRows.length > 0) {
            const delta = key.name === 'up' ? -1 : 1;
            sidetabSelected = (sidetabSelected + delta + sidetabRows.length) % sidetabRows.length;
            sidetabSectionScroll = null;
            if (sidetabRows[sidetabSelected]!.kind === 'workspace') {
              // Workspace parents are toggled with Enter; arrow selection never routes them to PTY attach.
            } else if (getSidetabViewMode() === 'workspaces') {
              status = '워크스페이스 PTY 선택 · /side bind 로 결합 · Enter 로 attach';
            } else if (sidetabRows[sidetabSelected]!.kind === 'tui') await switchSidetabSession(sidetabRows[sidetabSelected]!.sessionId, sidetabRows[sidetabSelected]!.ptyId);
            else {
              await ensureSidetabAttachments();
              sidetabAttachments?.select(sidetabRows[sidetabSelected]!);
            }
          }
          render();
          continue;
        }
        if (key.name.toLowerCase() === 's') {
          await focusSidetab();
          render();
          continue;
        }
        if (key.name.toLowerCase() === 'p') {
          returnToParent();
          render();
          continue;
        }
        if (/^[1-9]$/.test(key.name)) {
          sidetabEnabled = true;
          if (!sidetabOpen) await toggleSidetab();
          await selectSidetabIndex(Number(key.name) - 1);
          render();
          continue;
        }
        if (key.name === 'escape') {
          returnToInput();
          render();
          continue;
        }
        if (key.name.toLowerCase() === 'd' && sidetabAttachments?.hasModal()) {
          sidetabAttachments.handleKey({ name: '\\', ctrl: true, shift: false });
          sidetabAttachments.handleKey(key);
          render();
          continue;
        }
        if (sidetabAttachments?.hasRemoteView()) sidetabAttachments.showMain();
        await toggleSidetab();
      }
      // TOOL-RUN-FOLD / TURN-PROGRESS-CAPSULE — ctrl+o opens every folded tool run into its per-call rows, and folds them again (display only).
      if (key.ctrl && !key.shift && !key.alt && (key.name === 'o' || key.name === 'ㅐ')) {
        toolRunsExpanded = !toolRunsExpanded;
        inputLineFastFrame = null;
        render();
        continue;
      }
      if (key.ctrl && key.name === '\\') {
        if (!sidetabEnabled) {
          status = '사이드탭 off · /side on 으로 이 세션에서 켜기';
          render();
          continue;
        }
        sidetabChordPending = true;
        sidetabChordTimer = setTimeout(() => {
          if (!sidetabChordPending) return;
          sidetabChordPending = false;
          sidetabChordTimer = null;
          if (sidetabAttachments?.hasRemoteView()) sidetabAttachments.showMain();
          void toggleSidetab().then(render);
        }, 300);
        continue;
      }
      if (sidetabRename && (key.name === 'escape' || key.name === 'enter' || key.name === 'return')) {
        const pending = sidetabRename;
        sidetabRename = null;
        const nickname = input.editor.text.trim();
        input.setEditor(pending.previousEditor);
        if (key.name === 'escape') status = '사이드탭 이름 변경 취소';
        else {
          const row = sidetabRowById(pending.rowId);
          if (!nickname || !row?.ptyId) status = 'PTY 이름을 입력하거나 현재 항목을 다시 확인하세요';
          else {
            const { renamePty } = await import('../pty-shell/registry.js');
            status = renamePty(row.ptyId, nickname) ? 'PTY 이름 변경 완료' : 'PTY 이름 변경 실패';
            refreshSidetabRows();
          }
        }
        render();
        continue;
      }
      if (sidetabCloseRowId) {
        if (key.name.toLowerCase() === 'y') {
          const row = sidetabRowById(sidetabCloseRowId);
          if (row) {
            await ensureSidetabAttachments();
            status = sidetabAttachments?.kill(row) ? 'PTY 종료 요청 완료' : 'PTY 종료 불가';
            refreshSidetabRows();
          } else status = 'PTY 항목을 찾을 수 없습니다';
        } else status = 'PTY 종료 취소';
        sidetabCloseRowId = null;
        render();
        continue;
      }
      // GRAPH-VIEW-DETAIL-SIDETAB: Ctrl/Alt+click, Ctrl+G and the open detail's keys.
      if (graphDetail.handleKey(key, input.editor.text.length === 0)) {
        render();
        continue;
      }
      if (sidetabContextMenu) {
        // A terminal can emit a release after right-click; the parser may
        // normalize right-button release to an empty key. Keep the menu open.
        if ((key.name === 'mouse' && (key.mouse?.type === 'release' || key.mouse?.type === 'motion'))
          || (key.name === '' && !key.raw)) {
          render();
          continue;
        }
        const pending = sidetabContextMenu;
        sidetabContextMenu = null;
        const chosen = ({ '1': 'open', '2': 'rename', '3': 'close' } as const)[key.name as '1' | '2' | '3'];
        const allowed = pending.menu.items.some((item) => item.kind === 'command' && item.id === chosen);
        const row = chosen && allowed ? sidetabRowById(pending.rowId) : undefined;
        if (chosen === 'open' && row) await selectSidetabIndex(sidetabRows.findIndex((item) => item.id === row.id));
        else if (chosen === 'rename' && row?.ptyId) {
          sidetabRename = { rowId: row.id, previousEditor: input.editor };
          input.setText('');
          sidetabFocused = false;
          status = '새 PTY 이름 입력 · Enter 저장 · Esc 취소';
        } else if (chosen === 'close' && row) {
          sidetabCloseRowId = row.id;
          status = 'PTY 종료 확인 · y 실행 · 다른 키 취소';
        } else status = chosen ? '사이드탭 항목을 사용할 수 없습니다' : '사이드탭 메뉴 닫힘';
        render();
        continue;
      }
      if (sidetabFocused && key.name === 'escape') {
        if (sidetabRich) { sidetabRich = false; render(); continue; }
        returnToInput();
        render();
        continue;
      }
      if (sidetabFocused && sidetabOpen && key.name.toLowerCase() === 'g') {
        if (sidetabRich) sidetabRich = false;
        else {
          try {
            const [{ loadDeclaredPluginHandler }, { BUILTIN_DIR }] = await Promise.all([
              import('../plugins/core/declared-handler.js'), import('../plugins/core/host.js'),
            ]);
            richRead = await loadDeclaredPluginHandler<(runId?: string) => GraphInstanceView | null>(BUILTIN_DIR, 'richSidetabRead');
            richRender = await loadDeclaredPluginHandler<(view: GraphInstanceView, width: number, height: number, selectedNodeId?: string) => string[]>(BUILTIN_DIR, 'graphInstanceTerminal');
            sidetabRich = Boolean(richRead && richRender);
            refreshRichView();
          } catch { status = '그래프 사이드탭을 열 수 없습니다'; }
        }
        render();
        continue;
      }
      if (sidetabDragSource && key.name === 'mouse' && (key.mouse?.type === 'drag' || key.mouse?.type === 'release')) {
        const panelWidth = sidetabApi!.sidetabWidthForTerminal(process.stdout.columns || 0);
        const target = sidetabSectionFrame && key.mouse
          ? sidetabSectionTargetAt(sidetabSectionFrame, key.mouse.row, key.mouse.col, panelWidth) : undefined;
        if (key.mouse?.type === 'drag') sidetabDragOver = target?.kind === 'section' ? target.id : target?.kind === 'end' ? 'end' : null;
        else {
          const before = target?.kind === 'section' ? target.id : target?.kind === 'end' ? 'end' : sidetabDragOver;
          if (before && before !== sidetabDragSource) {
            sidetabSectionOrder = reorderSidetabSections(sidetabSectionOrder, sidetabDragSource, before);
            updateSessionMeta(id!, (meta) => { meta.uiState = { ...meta.uiState, sidetabSectionOrder }; });
            status = '사이드탭 구획 순서 저장';
          }
          sidetabDragSource = null;
          sidetabDragOver = null;
        }
        render();
        continue;
      }
      if (key.name !== 'mouse') { sidetabDragSource = null; sidetabDragOver = null; }
      if (key.name === 'mouse' && (key.mouse?.type === 'click' || key.mouse?.type === 'double-click' || key.mouse?.type === 'right-click')) {
        let panelClick = false;
        if (sidetabOpen && sidetabMode === 'list' && !sidetabAttachments?.hasRemoteView() && !sidetabAttachments?.hasModal()) {
          const panelWidth = sidetabApi!.sidetabWidthForTerminal(process.stdout.columns || 0);
          if (key.mouse.col <= panelWidth) {
            const target = sidetabSectionFrame
              ? sidetabSectionTargetAt(sidetabSectionFrame, key.mouse.row, key.mouse.col, panelWidth) : undefined;
            if (target?.kind === 'section' && key.mouse.type === 'click') sidetabDragSource = target.id;
            else {
              sidetabDragSource = null;
              if (target?.kind === 'row') {
                const row = sidetabRows[target.index];
                if (row) {
                  const { sidetabPointerAction, sidetabRowMenu } = await import('./sidetab/interaction.js');
                  const action = sidetabPointerAction(key, [{ rowId: row.id,
                    rect: { row: key.mouse.row, col: 1, width: panelWidth, height: 1 } }]);
                  if (action?.kind === 'select') await selectSidetabIndex(target.index);
                  else if (action?.kind === 'context-menu') {
                    const menu = sidetabRowMenu(row);
                    sidetabContextMenu = { rowId: row.id, menu };
                    status = `${menu.title} · 1 Open here · 2 Rename · 3 Close · Esc cancel`;
                  }
                }
              }
            }
            panelClick = true;
          }
        }
        if (!panelClick) sidetabDragSource = null;
        if (!panelClick && (key.mouse.type === 'click' || key.mouse.type === 'double-click') && !sidetabAttachments?.hasModal() && !sidetabAttachments?.hasRemoteView()) {
          const target = foldTargetAtScreenRow(logWindow.foldTargets, logWindow, key.mouse.row);
          // TOOL-RUN-FOLD — a click on a folded run line (or on any tool row while runs are open) toggles the per-call view.
          const clickedLine = lastFrameScreenLines[key.mouse.row - 1] ?? '';
          if (!target && (isToolRunLine(clickedLine) || (toolRunsExpanded && isToolActivityLine(clickedLine.replace(/\x1b\[[0-9;]*m/g, '').trimStart())))) {
            toolRunsExpanded = !toolRunsExpanded;
            render();
            continue;
          }
          // NOTICE-FOLD-1LINE — a click on a notice opens/folds it in place (the view and the focus stay as they are).
          if (target?.kind === 'tool' && toggleNoticePartFold(expandedNoticeRows, lastFrameMessages, target.index, target.part)) {
            lastFoldTargetKey = `tool:${target.index}${target.part === undefined ? '' : `#${target.part}`}`;
          } else if (target) {
            focus = 'log';
            lastFoldTargetKey = target.kind === 'message' ? `message:${target.id}` : `tool:${target.index}`;
            if (target.kind === 'message') {
              advanceMessageBlockDetail(target.id);
            } else if (expandedToolBlocks.has(target.index)) expandedToolBlocks.delete(target.index);
            else expandedToolBlocks.add(target.index);
          }
        }
        render();
        continue;
      }
      if (sidetabAttachments?.handleKey(key)) {
        render();
        continue;
      }
      if (publishApproval.session.handleKey(key)) {
        render();
        continue;
      }
      if (shellApproval.handleKey(key)) {
        render();
        continue;
      }
      if (harnessAskUser.active()) {
        if (key.name === 'escape') harnessAskUser.escape();
        else if (key.name === 'pageup' || key.name === 'pagedown') {
          harnessAskUser.scroll(key.name === 'pageup' ? 'up' : 'down');
        }
        else {
          const retainedDraft = interviewDraftText();
          const interviewInput = input.applyKey(key, [retainedDraft]);
          if (interviewInput.action === 'submit') {
            const answer = input.expandSubmission(interviewInput.submitted ?? '', [retainedDraft]);
            harnessAskUser.submit(answer);
          }
          else if (interviewInput.action === 'cancel') harnessAskUser.escape();
        }
        render();
        continue;
      }
      if (stopConfirmationSelection !== null) {
        if (key.name === 'escape') {
          const confirmationKind = stopConfirmationKind;
          stopConfirmationSelection = null;
          stopConfirmationKind = null;
          status = confirmationKind === 'long-shell' ? '긴 셸 명령 계속 실행 · Esc 취소' : '응답 중 · Esc 취소';
        } else if (key.name === 'up' || key.name === 'down') {
          stopConfirmationSelection = stopConfirmationSelection === 0 ? 1 : 0;
        } else if (key.name === 'y' || key.name === 'n' || key.name === 'enter' || key.name === 'return') {
          const stop = key.name === 'y' || ((key.name === 'enter' || key.name === 'return') && stopConfirmationSelection === 0);
          const confirmationKind = stopConfirmationKind;
          stopConfirmationSelection = null;
          stopConfirmationKind = null;
          if (stop) {
            turnAbort?.abort();
            queue.markInterrupted('esc');
            status = '응답 취소 중';
          } else status = confirmationKind === 'long-shell' ? '긴 셸 명령 계속 실행 · Esc 취소' : '응답 중 · Esc 취소';
        }
        render();
        continue;
      }
      const wheel = wheelDirection(key);
      if (wheel) {
        const wheelFrame = sidetabSectionFrame as SidetabSectionFrame | null;
        const panelWidth = sidetabApi?.sidetabWidthForTerminal(process.stdout.columns || 0) ?? 0;
        if (wheelFrame && key.mouse && key.mouse.col <= panelWidth) {
          sidetabSectionScroll = Math.max(0, Math.min(wheelFrame.maxStart,
            wheelFrame.start + (wheel === 'down' ? 3 : -3)));
          render();
          continue;
        }
        // Wheel over the chat moves the log only; the prompt and focus stay as they were.
        applyWheel(wheel);
        render();
        continue;
      }
      // Releases/motion left unclaimed by a pane are pointer events, not composer input.
      // In particular, releasing a fold click must not switch back to basic chat.
      if (key.name === 'mouse') continue;
      if (sidetabFocused && /^[1-9]$/.test(key.name)) {
        await selectSidetabIndex(Number(key.name) - 1);
        render();
        continue;
      }
      if (sidetabFocused && sidetabRich && (key.name === 'up' || key.name === 'down')) {
        const count = richNodeCount();
        if (count > 0) richSelectedIndex = (richSelectedIndex + (key.name === 'up' ? -1 : 1) + count) % count;
        render();
        continue;
      }
      if (sidetabFocused && key.name !== 'up' && key.name !== 'down') {
        render();
        continue;
      }
      if (sidetabOpen && (sidetabMode as 'list' | 'new') === 'new') {
        const action = newPtyPickerKey(key);
        sidetabMode = 'list';
        if (action.kind === 'spawn') {
          await ensureSidetabAttachments();
          sidetabAttachments?.spawn(action.character);
          refreshSidetabRows();
        }
        // Only a choice letter or Esc belongs to the picker; anything else closes it and is typed as usual.
        if (action.kind !== 'pass') {
          render();
          continue;
        }
      }
      if (sidetabOpen && (key.name === 'up' || key.name === 'down')) {
        const next = sidetabApi!.applySidetabKey({ open: sidetabOpen, selected: sidetabSelected }, key.name, sidetabRows.length);
        sidetabSelected = next.selected;
        sidetabSectionScroll = null;
        if (sidetabRows[sidetabSelected]) {
          if (sidetabRows[sidetabSelected]!.kind === 'workspace') { /* Workspace parents have no PTY target. */ }
          else if (getSidetabViewMode() === 'workspaces') status = '워크스페이스 PTY 선택 · /side bind 로 결합 · Enter 로 attach';
          else if (sidetabRows[sidetabSelected]!.kind === 'tui') await switchSidetabSession(sidetabRows[sidetabSelected]!.sessionId, sidetabRows[sidetabSelected]!.ptyId);
          else {
            await ensureSidetabAttachments();
            sidetabAttachments?.select(sidetabRows[sidetabSelected]!);
          }
        }
        render();
        continue;
      }
      if (sidetabOpen && input.editor.text.length === 0 && key.name === 'enter') {
        const selected = sidetabRows[sidetabSelected];
        if (selected) {
          if (toggleWorkspaceRow(selected)) {
            // The workspace parent has no PTY target; refresh to show or hide its member rows.
          } else if (selected.kind === 'tui') await switchSidetabSession(selected.sessionId, selected.ptyId);
          else {
            await ensureSidetabAttachments();
            sidetabAttachments?.select(selected);
          }
          refreshSidetabRows();
        }
        render();
        continue;
      }
      // An open queue panel is the top layer: its Esc closes it (the panel branch below) and never interrupts the
      // running turn. Ctrl+C still interrupts (ELN-QUEUE-ITEM-CONTROLS live check 11-18: Esc stopped the turn).
      // Same for an open @ picker: Esc closes the picker (handled below), never the running turn.
      if (busy && ((key.name === 'escape' && !queuePanel && !(focus === 'input' && atFileInput.current?.isOpen))
        || (key.ctrl && key.name === 'c'))) {
        if (key.name === 'escape') {
          if (shellEscSnapshotPending) continue;
          shellEscSnapshotPending = true;
          if (shellActivitySnapshotRequest.current?.()) {
            status = '셸 실행 상태 확인 중 · Esc';
            render();
            continue;
          }
          shellEscSnapshotPending = false;
          applyShellEscDecision();
          continue;
        }
        turnAbort?.abort();
        queue.markInterrupted();
        status = '응답 취소 중';
        render();
        continue;
      }
      if (busy && key.ctrl && key.name === 'd') {
        turnAbort?.abort();
        await turnDone;
        break;
      }
      if (!busy && focus === 'input' && !atFileInput.current?.isOpen && !slashPicker && !shellApproval.active()
        && contextAttachmentScrollMax > 0
        && ((key.name === 'pageup' && contextAttachmentScroll > 0)
          || (key.name === 'pagedown' && contextAttachmentScroll < contextAttachmentScrollMax))) {
        const delta = key.name === 'pageup' ? -contextAttachmentScrollStep : contextAttachmentScrollStep;
        contextAttachmentScroll = Math.max(0, Math.min(contextAttachmentScrollMax, contextAttachmentScroll + delta));
        render();
        continue;
      }
      // TUI-STICKY-SCROLLBACK: End jumps a scrolled view back to the newest rows (the «↓ N new · End to jump» hint).
      if (key.name === 'end' && scroll > 0 && !key.ctrl && !key.alt && !key.meta) {
        resetScroll('end-key');
        render();
        continue;
      }
      if (key.name === 'pageup' || key.name === 'pagedown') {
        focus = 'log';
        scroll = Math.max(0, scroll + (key.name === 'pageup' ? 10 : -10));
        render();
        continue;
      }
      // TUI-NEXT-FOLD — Enter/Space fold MessageBlocks; Tab/F still step through detail levels.
      if (focus === 'log' && (isToolFoldToggleKey(key.name) || key.name === 'space')) {
        const visibleTargets = logWindow.foldTargets.filter((candidate) => candidate.end >= logWindow.start
          && candidate.start < logWindow.start + logWindow.rows);
        const targetKey = (candidate: typeof visibleTargets[number]): string => candidate.kind === 'message' ? `message:${candidate.id}`
          : `tool:${candidate.index}${candidate.part === undefined ? '' : `#${candidate.part}`}`;
        const target = nextVisibleFoldTarget(visibleTargets, messageBlocks, messageBlockLevels, lastFoldTargetKey);
        if (target?.kind === 'message') {
          lastFoldTargetKey = targetKey(target);
          advanceMessageBlockDetail(target.id);
          render();
          continue;
        }
        if (target?.kind === 'tool') {
          lastFoldTargetKey = targetKey(target);
          if (toggleNoticePartFold(expandedNoticeRows, lastFrameMessages, target.index, target.part)) { /* NOTICE-FOLD-1LINE — by row id */ }
          else if (expandedToolBlocks.has(target.index)) expandedToolBlocks.delete(target.index);
          else expandedToolBlocks.add(target.index);
          render();
          continue;
        }
      }
      if (focus === 'log' && (key.name === 'up' || key.name === 'down')) {
        scroll = Math.max(0, scroll + (key.name === 'up' ? 1 : -1));
        render();
        continue;
      }
      if (focus === 'log' && key.name === 'escape') {
        focus = 'input';
        render();
        continue;
      }
      if (!busy && focus === 'input' && providerPicker?.isOpen) {
        const action = providerPicker.handleKey(key);
        if (action) {
          if (action.kind === 'dismissed') { providerPicker = null; status = 'provider 선택 닫힘 · Enter 전송'; }
          if (action.kind === 'selected') {
            providerPicker = null;
            const sessionId = id;
            if (!sessionId) status = '현재 대화를 찾을 수 없어 provider를 바꾸지 못했습니다';
            else {
              // Same door as typing /model <name>: tier cleared · seat recorded · one receipt line (TUI-MODEL-SWITCH-EASY).
              try {
                const { applyNextTuiModelSelection } = await import('./slash/model.js');
                status = safeStatusText((await applyNextTuiModelSelection(sessionId, action.command ?? `use ${action.provider}`)).status);
                refreshHandTitle('model');
              } catch (error) {
                status = `provider 실패: ${safeStatusText(error instanceof Error ? error.message : String(error))}`;
              }
            }
          }
          render();
          continue;
        }
      }
      // The @ picker answers while a turn runs too (a seat is busy most of the time — CEO 11-25: «@ shows nothing»).
      if (focus === 'input' && await handleAtPickerKey(key)) {
        render();
        continue;
      }
      const activeSlashPicker = slashPicker as { query: string; candidates: SlashPickerCandidate[]; selected: number; kind?: 'model-arg' } | null;
      let selectedSlashCommand: string | null = null;
      if (!busy && focus === 'input' && activeSlashPicker && slashPickerVisible) {
        if (key.name === 'escape') {
          dismissedSlashDraft = input.editor.text;
          slashPicker = null;
          slashNavigated = false;
          // TUI-SLASH-TEXT-KOREAN-AND-RESIDUE: the picker guide must not outlive the picker.
          if (status.startsWith('슬래시 명령')) status = 'Enter 전송 · Esc 취소 · Ctrl+Q 종료';
          render();
          continue;
        }
        if ((key.name === 'up' || key.name === 'down') && activeSlashPicker.candidates.length > 0) {
          activeSlashPicker.selected = (activeSlashPicker.selected + (key.name === 'up' ? -1 : 1) + activeSlashPicker.candidates.length) % activeSlashPicker.candidates.length;
          slashNavigated = true;
          render();
          continue;
        }
        if (key.name === 'tab' && !key.shift && activeSlashPicker.candidates[activeSlashPicker.selected]) {
          const modelArg = activeSlashPicker.kind === 'model-arg';
          // A completed model name needs no trailing space (Enter switches); `/model` + Tab opens the model choices next.
          input.setText(modelArg ? activeSlashPicker.candidates[activeSlashPicker.selected]!.value : `${activeSlashPicker.candidates[activeSlashPicker.selected]!.value} `);
          slashPicker = null;
          slashNavigated = false;
          status = '명령 완성 · Enter 전송';
          if (!modelArg) await refreshSlashPicker();
          render();
          continue;
        }
        // `/model ag` + Enter switches to the highlighted name; a line that already means something (`/model deep` ·
        // `/model agy:claude-opus-5-5`) is sent as typed unless the person moved the highlight.
        if ((key.name === 'enter' || key.name === 'return') && !key.shift && !key.alt && !key.ctrl
          && (slashNavigated || (activeSlashPicker.kind === 'model-arg'
            && (await import('./slash/model.js')).parseNextTuiModelCommand(input.editor.text).kind === 'invalid'))
          && activeSlashPicker.candidates[activeSlashPicker.selected]) {
          selectedSlashCommand = activeSlashPicker.candidates[activeSlashPicker.selected]!.value;
          slashPicker = null;
          slashNavigated = false;
        }
      }
      // ELN-QUEUE-PANEL-CTRLC-RACE (2026-11-18): the drain's synthetic auto-Enter is the door's own handoff, not
      // the person's key — the panel (and its «Editing queued item» Enter branch) reads real keys only, so the
      // handoff falls through to the ordinary submit path, which is its only purpose.
      if (queuePanel && key !== syntheticEnterKey) {
        const items = queue.items;
        // r3: explicit panel-action union breaks the circular inferred initializer at this line
        // (TS7022 — pregate r2 RED, receipt PREGATE-RED/39556-44919e10b3c9-원격 호스트).
        const action: QueuePanelAction | null = items.length > 0 ? queuePanelKey(key, items, queuePanel.selected, queuePanelViewing) : { kind: 'closed' as const };
        // Typing while the panel is open closes it and goes to the composer (same rule as the /side new picker):
        // Backspace and Enter can no longer cancel an item or overwrite the draft by accident (#38095 r1).
        if (action?.kind === 'pass') {
          queuePanel = null;
          queuePanelViewing = null;
          status = 'Queue closed';
        } else if (action) {
          const row = action.kind === 'toggle-delivery' || action.kind === 'cancel' || action.kind === 'edit' ? queue.get(action.id) : undefined;
          try {
            if (action.kind === 'moved') queuePanel.selected = queuePanelMove(items, queuePanel.selected, key.name === 'up' ? 'up' : 'down');
            else if (action.kind === 'view') {
              // OP #128306 ②: read-only full text — the item stays queued (viewing is not editing).
              queuePanelViewing = { id: action.id, scroll: 0 };
              status = 'Viewing queued text · ↑↓ scroll · v/Enter back · Esc close';
            } else if (action.kind === 'view-close') {
              queuePanelViewing = null;
              status = 'Queue list';
            } else if (action.kind === 'view-scroll' && queuePanelViewing) {
              queuePanelViewing.scroll = Math.max(0, queuePanelViewing.scroll + action.delta);
            } else if (action.kind === 'closed') { queuePanel = null; queuePanelViewing = null; status = 'Queue closed'; }
            else if (action.kind === 'refused') status = action.reason;
            else if (action.kind === 'toggle-delivery' && action.to === 'queue') {
              if (row?.steerId) steerRetract.current?.([row.steerId]);
              queue.changeDelivery(action.id, 'queue');
              status = 'Moved to queue · sends after the turn';
            } else if (action.kind === 'toggle-delivery') {
              // Offer the text to the running turn like a freshly typed steer; without a running turn it stays queued.
              const candidate = `steer-${++steerSerial}`;
              const steerText = row ? input.expandSubmission(row.text, [input.editor.text, ...queue.pendingTexts]).trim() : '';
              if (busy && steerText && steerRequest.current?.(candidate, steerText, false, undefined, steerAttachmentsFor(steerText))) {
                queue.changeDelivery(action.id, 'steer', candidate);
                status = 'Moved to steer · joins at the next tool boundary';
              } else status = 'No running turn to steer · kept in queue';
            } else if (action.kind === 'cancel') {
              if (row?.steerId) steerRetract.current?.([row.steerId]);
              queue.cancel(action.id, 'user');
              status = 'Queued item cancelled';
            } else if (action.kind === 'edit') {
              // Out of the queue while edited, so no drain can send it; Enter sends the edited text again.
              if (row?.steerId) steerRetract.current?.([row.steerId]);
              queue.cancel(action.id, 'edited');
              input.setText(action.text);
              editingQueuedItem = { id: action.id };
              queuePanel = null;
              queuePanelViewing = null;
              status = 'Editing queued item · Enter sends it again';
              debug.log('tui.next', 'queue-edit-started', { id: action.id, queued: queue.count });
            }
          } catch (error) {
            if (!(error instanceof NextTuiQueueConflictError)) throw error;
            status = 'Item was already delivered or changed';
          }
          if (queuePanel) {
            // Keep the selection on the moved row (order re-sorts steer before queue); clamp after a cancel.
            const order = queuePanelOrder(queue.items);
            const followed = action.kind === 'toggle-delivery' ? order.findIndex((entry) => entry.id === action.id) : -1;
            queuePanel.selected = followed >= 0 ? followed : Math.min(queuePanel.selected, Math.max(0, order.length - 1));
          }
          debug.log('tui.next', 'queue-panel', { action: action.kind, count: queue.count });
          render();
          continue;
        }
      }
      // One ↑ rule (upDownTarget): waiting items and an empty composer open the queue panel; history never takes over.
      if (focus === 'input' && key.name === 'up' && !key.ctrl && !key.alt && !key.shift && !key.meta && !slashPickerVisible
        && upDownTarget({ key: 'up', editor: input.editor, busy, queued: queue.count }) === 'queue-panel') {
        queuePanel = { selected: 0 };
        queuePanelViewing = null;
        status = `Queue · ${QUEUE_PANEL_HINT}`;
        render();
        continue;
      }
      // TUI-SLASH-DURING-TURN — a plain Enter on a «/명령» draft is not conversation input: it skips
      // the busy branch below (which would queue or steer it until the turn ends) and falls through to
      // the ordinary submit dispatch, which executes the command locally right now — turn-scoped targets
      // answer «다음 턴부터», unknown ones get the unknown-command notice. Commands that must keep the
      // busy branch (turn/session-scoped or busy-swapping) and non-command «/…» drafts stay queued as before.
      const slashCommandEnter = busy && (key.name === 'enter' || key.name === 'return') && !key.shift && !key.ctrl && !key.alt
        && input.editor.text.trim().startsWith('/')
        && isNextTuiSlashCommandDraft(input.editor.text, await loadNextTuiRouteRegistry());
      if (busy && !slashCommandEnter) {
        // HUMAN-INPUT-FIRST ③ (CEO 11-30 «Ctrl+Enter = 인터럽트 and 입력 · Claude Code 방식») — while a turn runs,
        // Ctrl+Enter (or Alt+Enter — kitty CSI-u / modifyOtherKeys) sends the draft ⊕ every waiting person chat line as
        // ONE urgent steer: the model stream stops now, finished tool results stay in the session, and the person's
        // words are the next model request. A terminal that cannot tell Ctrl+Enter from Enter (legacy: Ctrl+Enter = CR ·
        // Alt+Enter = ESC CR = Shift+Enter) uses the existing «empty Enter = push now» — it takes the same urgent steer
        // when person lines wait. No steer channel → the push-now probe (cut when safe). Idle keeps Ctrl/Alt+Enter =
        // newline; Shift+Enter · Ctrl+J stay newline always.
        const emptyEnterWithPersonLines = (key.name === 'enter' || key.name === 'return') && !key.shift && !key.ctrl && !key.alt
          && input.editor.text.trim().length === 0 && queue.items.some((item) => item.kind === 'user' && item.mode === 'chat');
        if (isInterruptSubmitKey(key) || emptyEnterWithPersonLines) {
          const draft = input.editor.text.trim();
          if (draft.length > 0 && !isTurnTypeaheadSteerable(draft)) {
            status = 'Command lines wait for the turn · Enter queues it';
            render();
            continue;
          }
          if (interruptWithPersonLines(draft, 'key') !== 'none') {
            render();
            continue;
          }
        }
        if (key.name === 'up' && key.ctrl && !key.alt && !key.shift && !key.meta) {
          if (pushNowCommitting()) {
            status = '지금 제출 중 · 응답 전환 뒤 입력 가능';
            render();
            continue;
          }
          // A pending probe has no authority to abort after this recall.
          pushNowSnapshotPending = false;
          pushNowRequestId = null;
          pushNowPhase = null;
          const recalled = queue.recall(input.editor.text);
          if (recalled && recalled.steerIds.length > 0) steerRetract.current?.(recalled.steerIds);
          if (recalled) {
            input.setText(recalled.text);
            input.clearHistory();
            status = `대기 ${recalled.count}건을 입력칸으로 · 응답 중`;
            debug.log('tui.next', 'queue-recalled', { count: recalled.count });
          }
          render();
          continue;
        }
        if ((key.name === 'enter' || key.name === 'return') && !key.shift && !key.ctrl && !key.alt
          && input.editor.text.trim().length === 0 && queue.count > 0) {
          if (pushNowCommitting()) {
            status = '지금 제출 중 · 응답 전환 뒤 입력 가능';
            render();
            continue;
          }
          // The child decides and aborts in one event-loop tick, before another tool can start.
          if (!pushNowSnapshotPending) {
            const requestId = `push-${++pushNowRequestSerial}`;
            pushNowSnapshotPending = pushNowRequest.current?.(requestId) === true;
            pushNowRequestId = pushNowSnapshotPending ? requestId : null;
            pushNowPhase = pushNowSnapshotPending ? 'checking' : null;
            status = pushNowSnapshotPending ? '도구 실행 상태 확인 중 · 대기 입력 유지' : '도구 상태 확인 불가 · 대기 입력 유지';
          }
          render();
          continue;
        }
        // ↑/↓ while a turn runs: line moves in a multi-line draft; the queue-panel case opened its panel above;
        // otherwise prompt history.
        if ((key.name === 'up' || key.name === 'down') && !key.ctrl && !key.alt && !key.shift && !key.meta) {
          const target = upDownTarget({ key: key.name, editor: input.editor, busy: true, queued: queue.count });
          if (target === 'line') input.setEditor(moveEditorLine(input.editor, key.name));
          else if (target === 'history') input.browseHistory(key.name, historyPrompts());
          render();
          continue;
        }
        const pending = input.applyKey(key, queue.pendingTexts);
        if (pending.action === 'edit') await refreshAtPicker();
        else if (pending.action === 'submit' || pending.action === 'cancel') atFileInput.current?.close();
        if (pending.action === 'submit' && pending.submitted) rememberPrompt(pending.submitted);
        if (pending.action === 'submit' && pending.submitted) {
          resetScroll('submit');
          // OBSERVE-TURN-EVENT-LIFECYCLE — 턴 중 사람 줄 도착(조향/대기 판정은 바로 아래).
          try { emitTurnLife('turn-life:event-arrived', { source: 'human', busy: true, arrivedAt: Date.now() }); } catch { /* observability is fail-open */ }
          const routeRegistry = await loadNextTuiRouteRegistry();
          const pendingRoute = routeRegistry.resolveNextTuiRoute(pending.submitted, routeRegistry.NEXT_TUI_INPUT_CONTEXT);
          if (pendingRoute?.action === 'quit') {
            humanQuitRequested = true;
            turnAbort?.abort('human quit command');
            break;
          }
          if (pendingRoute?.id === 'session.new') {
            // A turn still writes to the current session; switching under it would split the reply.
            status = (await requestNewTuiSession({ busy: true, from: id })).status;
            render();
            continue;
          }
          if (pendingRoute?.id === 'session.compact') {
            // The running turn owns the session file; rewriting it underneath would race the reply.
            status = COMPACT_BUSY_STATUS;
            render();
            continue;
          }
          if (pendingRoute?.id === 'session.resume' && parseResumeCommand(pending.submitted)) {
            // Same reason as /new: the running turn still writes to the current session.
            status = RESUME_BUSY_STATUS;
            render();
            continue;
          }
          if (pendingRoute?.id === 'model') {
            // SEAT-MODEL-SURVIVES-MIGRATION: a tier choice (`/model deep` · also via els send / msg-wake paste) applies now —
            // it only changes the next turn, so queueing it lost it (live 11-27 11:1x: Queue 0 · still terra).
            const { applyNextTuiModelTier, busyModelCommand, writeBusySeatModel } = await import('./slash/model.js');
            const tierNow = busyModelCommand(pending.submitted);
            if (tierNow && id) {
              applyNextTuiModelTier(id, tierNow.tier, tierNow.choice);
              refreshHandTitle('model');
              status = `모델: ${tierNow.label} · 다음 턴부터 적용`;
              debug.log('tui.next', 'model-tier-applied-while-busy', { tier: tierNow.tier, choice: tierNow.choice });
              render();
              continue;
            }
            const desired = writeBusySeatModel(pending.submitted);
            if (desired) {
              status = desired.ok ? `모델: ${desired.model} · 다음 턴부터 적용` : `모델 설정 실패: ${safeStatusText(desired.message)}`;
              debug.log('tui.next', 'model-desired-while-busy', desired);
              render();
              continue;
            }
          }
          // Queued, not put back: it leaves on its own after this turn settles (herdr `pane run` and msg-wake
          // pastes arrive here too, so an outside prompt during a turn is kept, not lost).
          // A200: a chat line also goes to the running turn as a steer — it joins the next model request
          // (after the current tool results); the queue row stays as «조향 대기» until the child confirms.
          // ELN-QUEUE-SUPERSEDE: same target ⊕ correction word → a «대체 후보» hint (no status change, §6 inv. 10).
          // The steer carries its one model-context line; the queue records the hint at enqueue.
          const pendingFull = committedPersonText(pending.submitted);
          const replacementPreview = queue.previewReplacementCandidate(pendingFull);
          const replacementOld = replacementPreview.kind === 'candidate' ? queue.get(replacementPreview.candidateFor) : undefined;
          let steerId: string | undefined;
          // HUMAN-INPUT-FIRST ① — the SEAT-NOTICE-BOOT-RACE hold applies inside the boot window only.
          const heldByBoot = personSteerHeldByBoot();
          if (steerRequest.current && heldByBoot && isTurnTypeaheadSteerable(pending.submitted)) {
            // SEAT-NOTICE-BOOT-RACE: right after boot the running turn is the auto-started notice turn
            // — the person's first words must not steer into it.
            debug.log('tui.next', 'person-first-queued-not-steered', {
              length: pending.submitted.length, count: queue.count,
            });
          }
          if (steerRequest.current && !heldByBoot && isTurnTypeaheadSteerable(pending.submitted)) {
            const candidate = `steer-${++steerSerial}`;
            const expanded = pendingFull.trim();
            const steerLine = replacementPreview.kind === 'candidate' && replacementOld
              ? replacementCandidateContextLine(replacementPreview, replacementOld.text, replacementOld.status)
              : null;
            const steerText = expanded && steerLine ? withReplacementCandidateContext(expanded, steerLine) : expanded;
            if (steerText && steerRequest.current(candidate, steerText, false, undefined, steerAttachmentsFor(steerText))) steerId = candidate;
          }
          const enqueued = queue.enqueue(pendingFull, steerId);
          const detected = queue.replacementCandidate(enqueued.id);
          const detectedOld = detected ? queue.get(detected.candidateFor) : undefined;
          if (detected && detectedOld) {
            pushNotice(replacementCandidateScreenLine(detected, detectedOld.text));
            debug.log('tui.next', 'queue-replacement-candidate', { id: enqueued.id, candidateFor: detected.candidateFor, targets: detected.targets });
          }
          status = steerId
            ? `조향 대기 ${queue.steerCount}건 · 다음 도구 경계에 넣음 · Esc 취소`
            : '응답 중 · 완료 뒤 순서대로 전송 · Esc 취소';
          debug.log('tui.next', steerId ? 'steer-sent' : 'queue-enqueued', { length: pending.submitted.length, count: queue.count });
          // OBSERVE-TURN-EVENT-LIFECYCLE — 조향이면 steer, 아니면 대기열 wait(capsule 은 여기서 모른다 → 생략).
          try { emitTurnLife('turn-life:event-while-busy', { source: 'human', action: steerId !== undefined ? 'steer' : 'wait' }); } catch { /* observability is fail-open */ }
        }
        render();
        continue;
      }
      if (key.name === 'up' || key.name === 'down') {
        if (upDownTarget({ key: key.name, editor: input.editor, busy: false, queued: queue.count }) === 'line')
          input.setEditor(moveEditorLine(input.editor, key.name));
        else input.browseHistory(key.name, historyPrompts());
        slashPicker = null;
        render();
        continue;
      }
      focus = 'input';
      if (selectedSlashCommand !== null) input.setEditor(replaceSlashPickerQuery(input.editor, selectedSlashCommand));
      // U1a · #22868 — the empty-input Ctrl+C contract, carried over from the chat key loop: first press
      // arms (hint), second press within CTRL_C_ARM_MS exits, text present clears the input. The composer's
      // own quit-on-empty-Ctrl+C (applyComposerKey) never fires for Ctrl+C because this runs first.
      if (key.ctrl && (key.name === 'c' || key.name === 'ㅊ') && !key.shift && !key.alt) {
        const ctrlC = resolveCtrlCInInput({ text: input.editor.text, now: Date.now(), armedAt: ctrlCArmedAt });
        ctrlCArmedAt = ctrlC.armedAt;
        status = ctrlC.hint ?? status;
        if (ctrlC.action === 'arm-exit') ctrlCHintText = ctrlC.hint;
        if (ctrlCHintTimer) clearTimeout(ctrlCHintTimer);
        ctrlCHintTimer = null;
        if (ctrlC.action === 'arm-exit') {
          // The hint promises «one more press exits» only while that is true — expire it with the arm.
          const armedAt = ctrlC.armedAt;
          ctrlCHintTimer = setTimeout(() => {
            ctrlCHintTimer = null;
            if (ctrlCArmedAt !== armedAt) return;
            ctrlCArmedAt = null;
            // #22868 «다른 키 사이엔 아무것도 안 함»(#39550 r4): 슬롯에 자기 안내가 남아 있을 때만 되돌린다 —
            // 그 사이 다른 안내(글 입력·Enter·Esc 취소 등)가 세워져 있으면 그 안내를 지우지 않는다.
            if (status === ctrlCHintText) status = 'Enter 전송 · Esc 취소 · Ctrl+Q 종료';
            ctrlCHintText = null;
            render();
          }, CTRL_C_ARM_MS + 50);
          ctrlCHintTimer.unref?.();
        }
        if (ctrlC.action === 'clear-input') {
          // Disarmed by text: the «one more press exits» promise is void — retire the hint with the arm,
          // mirroring the expiry timer above (a hint may never outlive the arm that made it).
          if (status === ctrlCHintText) status = 'Enter 전송 · Esc 취소 · Ctrl+Q 종료';
          ctrlCHintText = null;
          input.setText('');
          input.retainLivePasteTokens([input.editor.text, ...queue.pendingTexts]);
          input.noteAction('cancel');
          // TUI-CTRLC-CLEAR-PICKER-CLEANUP-FU (REVIEW-2 #131196 · OP #131201): clear-input cancels the
          // composer text, so the popups that text opened (at picker · / picker) and its navigation state
          // (slashNavigated) must close with it — the same cleanup the common cancel path below does for
          // submit/cancel/quit. Otherwise the next Tab/Enter can fire an already-cancelled candidate.
          if (editingQueuedItem) {
            const finishedId = editingQueuedItem.id;
            editingQueuedItem = null;
            debug.log('tui.next', 'queue-edit-ended', { id: finishedId, reason: 'clear-input', queued: queue.count });
            if (!busy && queue.count > 0) injectKey(queueWake);
          }
          atFileInput.current?.close();
          slashPicker = null;
          slashNavigated = false;
        }
        if (ctrlC.action === 'exit') break;
        render();
        continue;
      }
      const result = input.applyKey(key, queue.pendingTexts);
      input.noteAction(result.action);
      if (result.action === 'edit') {
        if (editingQueuedItem && input.editor.text.trim() === '') {
          const finishedId = editingQueuedItem.id;
          editingQueuedItem = null;
          debug.log('tui.next', 'queue-edit-ended', { id: finishedId, reason: 'cleared', queued: queue.count });
          if (!busy && queue.count > 0) injectKey(queueWake);
        }
        await refreshAtPicker();
        await refreshSlashPicker();
      } else if (result.action === 'submit' || result.action === 'cancel' || result.action === 'quit') {
        if (editingQueuedItem) {
          const finishedId = editingQueuedItem.id;
          editingQueuedItem = null;
          debug.log('tui.next', 'queue-edit-ended', { id: finishedId, reason: result.action, queued: queue.count });
          if (!busy && queue.count > 0 && result.action === 'cancel') injectKey(queueWake);
        }
        atFileInput.current?.close();
        slashPicker = null;
        slashNavigated = false;
      }
      if (restoreDraft !== null) {
        // A queued submission just left through this Enter; what the person was typing comes back.
        if (result.action === 'submit') input.setText(restoreDraft);
        restoreDraft = null;
      }
      if (result.action === 'quit') break;
      if (result.action === 'cancel') {
        status = '입력 취소됨 · Enter 전송 · Ctrl+Q 종료';
        input.retainLivePasteTokens([input.editor.text, ...queue.pendingTexts]);
      }
      if (result.action === 'submit' && result.submitted) {
        resetScroll('submit');
        const submittedFull = input.expandSubmission(result.submitted, [input.editor.text, ...queue.pendingTexts]);
        // TUI-LONG-PASTE-SPIN — a submission that held a paste chip is a pasted document: ONE item, never split into
        // bulk-triage asks (live: a 48-line pasted report became 42 «asks» and a 46-line card).
        if (PASTE_CHIP.test(result.submitted)) rememberPastedSubmission(submittedFull);
        // 지운 붙여넣기의 원문은 놓는다 — 입력칸·대기열에 남은 토큰만 쥔다(r3 must-fix).
        input.retainLivePasteTokens([input.editor.text, ...queue.pendingTexts]);
        const submitted = submittedFull.trim();
        rememberPrompt(submitted);
        // A submitted command replaces the picker guide; commands that set no status leave the default.
        if (status.startsWith('슬래시 명령')) status = 'Enter 전송 · Esc 취소 · Ctrl+Q 종료';
        if (submitted === '/tasks') {
          const lines = backgroundJobs.taskLines();
          activity = lines.length > 0 ? [`${lines.length} tasks · /tasks stop <id prefix> to cancel`] : ['No background Agent tasks'];
          status = 'Task list · Enter to send';
          render();
          continue;
        }
        if (submitted === '/agent' || submitted.startsWith('/agent ')) {
          // AGENT-STEER — the person's correction to a running agent (or resume of a finished one).
          const { parseAgentSlash } = await import('../agent/agent-steer.js');
          const parsed = parseAgentSlash(submitted);
          const target = parsed ? backgroundJobs.resolveAgent(parsed.to) : null;
          if (!parsed) status = 'Usage: /agent <name> <text> · quote a name with spaces';
          else if (!target || !id) {
            const names = backgroundJobs.agentNames();
            status = `No agent named '${parsed.to}' · known: ${names.length ? names.join(', ') : '(none)'}`;
          } else {
            const { requestLocalChatAgentSend } = await import('../tui-client/local-chat-turn.js');
            const verb = target.state === 'running' || target.state === 'pending' ? 'Correction sent to' : 'Resuming';
            status = requestLocalChatAgentSend(id, target.id, parsed.body) ? `${verb} ${target.label}` : 'Agent send failed';
          }
          render();
          continue;
        }
        if (submitted.startsWith('/tasks stop ')) {
          const prefix = submitted.slice('/tasks stop '.length).trim();
          const taskId = prefix.length >= 4 ? backgroundJobs.resolveTask(prefix) : null;
          if (!taskId || !id) status = 'Enter a unique task ID prefix of at least 4 characters';
          else {
            const { requestLocalChatTaskStop } = await import('../tui-client/local-chat-turn.js');
            status = requestLocalChatTaskStop(id, taskId) ? `Stop requested for task ${backgroundJobs.displayTaskId(taskId)}` : 'Task stop request failed';
          }
          render();
          continue;
        }
        const routeRegistry = await loadNextTuiRouteRegistry();
        const route = routeRegistry.resolveNextTuiRoute(submitted, routeRegistry.NEXT_TUI_INPUT_CONTEXT);
        // Existing registry commands remain usable during a wizard confirmation.
        // Ordinary text (including the wizard phrase itself) is still the wizard's answer.
        if (pluginWizardFlow && (!route || route.id === 'plugin.wizard')) {
          const turn = await pluginWizardFlow.answer(submitted);
          if (turn.kind === 'confirmation-required') {
            activity.push('저장 여부를 “네” 또는 “아니오”로 답해 주세요.');
          } else {
            if (turn.kind === 'saved') {
              pluginWizardFlow = null;
              activity.push(`플러그인 저장 완료: ${turn.id}`);
            } else if (turn.kind === 'declined') {
              pluginWizardFlow = null;
              activity.push('플러그인 초안을 저장하지 않았습니다.');
            } else if (turn.kind === 'error') activity.push(turn.message);
          }
          status = 'Enter 전송';
          render();
          continue;
        }
        if (!route && !submitted.startsWith('/')) {
          // TUI-WAKE-NOTICE-HIDDEN: a notice never sits below the person's newest message.
          notices = nextNoticeRows(notices, { kind: 'person' }, noticeGate);
          internalNotices = [];
          pendingEcho = { role: 'user', content: submittedFull, ts: new Date().toISOString() };
          pendingEchoStart = messages.length;
          render();
        }
        if (route?.action === 'quit') break;
        if (route?.id === 'session.new') {
          pluginWizardFlow = null;
          const next = await requestNewTuiSession({ busy, from: id });
          if (next.kind === 'started') {
            loopBranch?.stop();
            const previous = id;
            backgroundSubscription.stop?.();
            backgroundSubscription.stop = undefined;
            capsuleSubscription.stop?.();
            capsuleSubscription.stop = null;
            capsuleActivitySubscription.stop?.();
            capsuleActivitySubscription.stop = null;
            if (previous) {
              const { closeLocalChatSession } = await import('../tui-client/local-chat-turn.js');
              await closeLocalChatSession(previous);
            }
            saveMessageBlockSession();
            saveDisplaySnapshot('new');
            // The new conversation inherits the TUI's session provider (TUI-NEW-SESSION-KEEPS-PROVIDER).
            await carrySessionProvider(previous, next.id);
            id = next.id;
            setTuiForegroundSessionId(id);
            bindWakeupSession?.(id);
            restoreMessageBlockSession(id);
            lastFoldTargetKey = null;
            // MSG-PENDING-QUESTION-STALE (d) — the old session's pending-question banners end with it; one digest line stays.
            try {
              const dropped = questionGate.dropAll();
              if (dropped.length > 0) pushNotice((require('../msg/msg-wait-contract.js') as typeof import('../msg/msg-wait-contract.js')).questionDigestLine(dropped));
            } catch { /* fail-open */ }
            expandedNoticeRows.clear();
            lastResumeRows = null;
            session = loadSession(id);
            messages = [];
            expandedToolBlocks.clear();
            backgroundJobs.setSessionId(id);
            backgroundJobs.clear();
            activity = [];
            resetScroll('session-switch');
            focus = 'input';
            input.clearHistory();
          }
          status = next.status;
          render();
          continue;
        }
        if (route?.id === 'session.compact') {
          if (!id) {
            status = COMPACT_NO_SESSION_STATUS;
            render();
            continue;
          }
          startCompaction(id);
          continue;
        }
        const resumeCommand = route?.id === 'session.resume' ? parseResumeCommand(submitted) : null;
        if (resumeCommand?.kind === 'list') {
          const { resumeCandidates, resumeListLines } = await import('./slash/resume.js');
          lastResumeRows = resumeCandidates(id);
          activity = resumeListLines(lastResumeRows, id).map(safeStatusText);
          status = '/resume <번호|id 앞자리> 로 이어 가기 · Enter 전송';
          debug.log('tui.next', 'session-resume-list', { from: id, rows: activity.length });
          render();
          continue;
        }
        if (resumeCommand?.kind === 'load') {
          const { requestResumeTuiSession, resumeCandidates } = await import('./slash/resume.js');
          const next = requestResumeTuiSession({ busy, from: id, prefix: resumeCommand.prefix, rows: lastResumeRows ?? resumeCandidates(id) });
          if (next.kind === 'started') {
            loopBranch?.stop();
            const previous = id;
            backgroundSubscription.stop?.();
            backgroundSubscription.stop = undefined;
            capsuleSubscription.stop?.();
            capsuleSubscription.stop = null;
            capsuleActivitySubscription.stop?.();
            capsuleActivitySubscription.stop = null;
            if (previous) {
              const { closeLocalChatSession } = await import('../tui-client/local-chat-turn.js');
              await closeLocalChatSession(previous);
            }
            saveMessageBlockSession();
            saveDisplaySnapshot('resume');
            id = next.id;
            setTuiForegroundSessionId(id);
            bindWakeupSession?.(id);
            restoreMessageBlockSession(id);
            lastFoldTargetKey = null;
            expandedNoticeRows.clear();
            lastResumeRows = null;
            session = loadSession(id);
            vanishReload ??= 'session-reload';
            messages = session ? paintSessionRows(id, session.messages, 'resume') : [];
            expandedToolBlocks.clear();
            backgroundJobs.setSessionId(id);
            backgroundJobs.clear();
            activity = [];
            resetScroll('resume');
            focus = 'input';
            input.clearHistory();
          }
          status = safeStatusText(next.status);
          render();
          continue;
        }
        if (route?.id === 'model') {
          const { applyNextTuiModelTier, parseNextTuiModelCommand } = await import('./slash/model.js');
          const parsed = parseNextTuiModelCommand(submitted);
          if (parsed.kind === 'tier') {
            if (!id) {
              status = '현재 대화를 찾을 수 없어 모델 설정을 적용하지 못했습니다';
            } else {
              applyNextTuiModelTier(id, parsed.tier, parsed.choice);
              refreshHandTitle('model');
              status = `모델: ${parsed.label} · 다음 턴부터 적용`;
            }
            render();
            continue;
          }
          if (parsed.kind === 'invalid') {
            // TUI-MODEL-SWITCH-EASY: the reason is the answer — on the status line, not only in a folded activity row.
            activity = parsed.message.split('\n').map(safeStatusText);
            status = safeStatusText(parsed.message.split('\n')[0] ?? 'Unknown model');
            render();
            continue;
          }
          if (parsed.kind === 'list') {
            status = 'Loading models';
            render();
            const { nextTuiModelListLines } = await import('./slash/model.js');
            activity = (await nextTuiModelListLines(id ?? undefined)).map(safeStatusText);
            scroll = Math.max(0, activity.length - logWindow.rows);
            status = 'Switch: /model <name> · Tab completes';
            render();
            continue;
          }
          const command = parsed.providerCommand;
          if (!command.trim() || command.trim() === 'list') {
            status = 'provider 목록 확인 중';
            render();
            // TUI-MODEL-SWITCH-EASY: model-level rows (agy · claude subscriptions included), not one default model per provider.
            const [{ nextTuiModelPickerEntries }, picker] = await Promise.all([import('./slash/model.js'), import('./input/provider-picker.js')]);
            providerPicker = picker.createProviderPickerPanel(await nextTuiModelPickerEntries(id ?? undefined), 'Model');
            status = 'provider 선택 · ↑↓ · Enter 적용 · Esc 닫기';
            render();
            continue;
          }
          if (/^use\s/u.test(command.trim())) {
            // TUI-MODEL-SWITCH-EASY: one door for every explicit choice (/model <name> · /provider use · the picker).
            if (!id) { status = '현재 대화를 찾을 수 없어 provider를 바꾸지 못했습니다'; render(); continue; }
            try {
              const { applyNextTuiModelSelection } = await import('./slash/model.js');
              const applied = await applyNextTuiModelSelection(id, command, parsed.model);
              status = safeStatusText(applied.status);
              debug.log('tui.next', 'model-selected', { command, status: applied.status });
            } catch (error) {
              status = `provider 실패: ${safeStatusText(error instanceof Error ? error.message : String(error))}`;
            }
            refreshHandTitle('model');
            render();
            continue;
          }
          activity = ['provider 목록 조회 중'];
          setBusy(true);
          // OBSERVE-TURN-EVENT-LIFECYCLE — 채팅 턴 밖의 busy(provider): provider 문 관측.
          try { emitTurnLife('turn-life:turn-start', { door: 'provider', turnSessionId: id, eventId: id, source: 'slash:model' }); } catch { /* observability is fail-open */ } // 출처: TC #92565 — eventId = turnSessionId
          status = 'provider 조회 중 · Esc 취소';
          const abort = new AbortController();
          turnAbort = abort;
          turnDone = import('../tui-client/local-provider-command.js')
            .then(({ runLocalProviderCommand }) => runLocalProviderCommand(command, abort.signal, (line) => {
              activity.push(safeStatusText(line));
              activity = activity.slice(-80);
              render();
            }, id ?? undefined))
            .then(() => {
              // `use` never reaches here (applyNextTuiModelSelection above records a seat choice) — only models · refresh.
              refreshHandTitle('model'); status = 'provider 명령 완료 · Enter 전송';
            })
            .catch((error: unknown) => {
              const message = error instanceof Error ? error.message : String(error);
              status = message === 'provider lookup cancelled' || message === 'provider switch cancelled'
                ? 'provider 명령 취소됨 · Enter 전송'
                : `provider 실패: ${safeStatusText(message)}`;
            })
            .finally(() => {
              setBusy(false);
              turnAbort = null;
              settle();
              render();
            });
          render();
          continue;
        }
        if (route?.branchHost === 'loop' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('../tui-client/next-loop-command.js');
          loopBranch ??= branch.createNextTuiLoopBranch(
            () => wakeup?.gate ?? null,
            (event, data) => debug.log('dashboard.loop', event, data),
          );
          activity.push(...loopBranch.run(submitted));
          status = 'Enter 전송';
          render();
          continue;
        }
        if (route?.branchHost === 'plugin-wizard' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/plugin-wizard.js');
          pluginWizardFlow = branch.createPluginWizardFlow();
          const turn = await pluginWizardFlow.start(submitted);
          if (turn.kind === 'proposal') activity.push(...branch.formatPluginWizardProposal(turn.proposal).map(safeStatusText));
          else if (turn.kind === 'error') {
            pluginWizardFlow = null;
            activity.push(safeStatusText(turn.message));
          }
          status = '플러그인 초안 확인 · Enter 전송';
          render();
          continue;
        }
        if (route?.branchHost === 'harness' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/harness.js');
          const request = branch.parseNextTuiHarnessCommand(submitted);
          if (!request) {
            activity.push(branch.NEXT_TUI_HARNESS_USAGE);
            render();
            continue;
          }
          activity = [safeStatusText(branch.nextTuiHarnessStartLine(request))];
          setBusy(true);
          // OBSERVE-TURN-EVENT-LIFECYCLE — 채팅 턴 밖의 busy(하니스): harness 문 관측.
          try { emitTurnLife('turn-life:turn-start', { door: 'harness', turnSessionId: id, eventId: id, source: 'slash:harness' }); } catch { /* observability is fail-open */ } // 출처: TC #92565 — eventId = turnSessionId
          status = '하니스 진행 중 · Esc 취소';
          const abort = new AbortController();
          turnAbort = abort;
          turnDone = branch.runNextTuiHarnessBranchRoute(request, abort.signal, (line) => {
              activity.push(safeStatusText(line));
              activity = activity.slice(-80);
              render();
            }, options.harnessRunner)
            .then(() => { status = '하니스 명령 완료 · Enter 전송'; })
            .catch((error: unknown) => {
              const message = error instanceof Error ? error.message : String(error);
              status = message === '하니스 호출을 취소했습니다'
                ? '하니스 호출 취소됨 · Enter 전송'
                : `하니스 실패: ${safeStatusText(message)}`;
            })
            .finally(() => {
              setBusy(false);
              turnAbort = null;
              settle();
              render();
            });
          render();
          continue;
        }
        if (route?.branchHost === 'memory' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/memory.js');
          activity = branch.runNextTuiMemoryBranchRoute(submitted).split('\n').map(safeStatusText);
          status = 'Enter 전송';
          render();
          continue;
        }
        if (route?.branchHost === 'decide' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/decide.js');
          decideBranchRoute ??= branch.createNextTuiDecideBranchRoute();
          activity = decideBranchRoute(submitted).split('\n').map(safeStatusText);
          status = 'Enter 전송';
          render();
          continue;
        }
        if (route?.id === 'graph') {
          graphDetail.runCommand(submitted);
          render();
          continue;
        }
        if (route?.action === 'help') {
          const helpLines = (await loadNextTuiRouteRegistry()).buildNextTuiHelpLines();
          // Replace, not append: repeated /help shows one help block, not a growing stack.
          activity = [...helpLines];
          // A 24-row terminal cannot show every command and the Keys section at once.
          // Start at this help block's first line; PgDn reaches the remaining commands and keys.
          scroll = Math.max(0, helpLines.length - logWindow.rows);
          status = scroll > 0 ? 'PgDn 나머지 명령·키 보기 · Esc 입력' : 'Enter 전송';
          render();
          continue;
        }
        if (route?.branchHost === 'now' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/now.js');
          activity = ['Loading current context…'];
          nowPending = true;
          setBusy(true);
          // OBSERVE-TURN-EVENT-LIFECYCLE — 채팅 턴 밖의 busy(now 분기): internal 문 관측.
          try { emitTurnLife('turn-life:turn-start', { door: 'internal', turnSessionId: id, eventId: id, source: 'slash:now' }); } catch { /* observability is fail-open */ } // 출처: TC #92565 — eventId = turnSessionId
          status = '현재 맥락 조회 중 · Esc 취소';
          const abort = new AbortController();
          turnAbort = abort;
          render();
          turnDone = branch.runNextTuiNowBranchRoute(submitted, {
            chatLines: activity,
            setChatScrollOffset: (value) => { scroll = Math.max(0, Math.min(value, maxScroll)); },
            signal: abort.signal,
            onUpdate: render,
          }).finally(() => {
            activity.shift();
            nowPending = false;
            setBusy(false);
            turnAbort = null;
            status = 'Enter 전송';
            settle();
            render();
          });
          continue;
        }
        if (route?.branchHost === 'context' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/context.js');
          branch.runNextTuiContextBranchRoute(submitted, {
            chatLines: activity,
            attachments: atAttachmentTokens,
            attachmentPage: contextAttachmentPage,
            attachmentPageSize: 1,
            setAttachmentPage: (value) => { contextAttachmentPage = value; },
            setAttachmentArea: (lines) => {
              contextAttachmentAreaVisible = true;
              contextAttachmentArea = [...lines];
              contextAttachmentScroll = 0;
            },
            setChatScrollOffset: (value) => { scroll = Math.max(0, Math.min(value, maxScroll)); },
          });
          status = 'Enter 전송';
          render();
          continue;
        }
        if (route?.branchHost === 'app' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/app/index.js');
          await branch.runNextTuiAppBranchRoute(submitted, {
            chatLines: activity,
            cwd: process.cwd(),
            setChatScrollOffset: (value) => { scroll = Math.max(0, Math.min(value, maxScroll)); },
          });
          status = 'Enter 전송';
          render();
          continue;
        }
        if (route?.branchHost === 'sidetab' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/sidetab/route.js');
          await branch.runNextTuiBranchRoute(submitted, {
            state: () => ({ open: sidetabOpen, viewMode: sidetabViewMode, rememberedOpen: sidetabOpenBySession.get(id!) === true }),
            setEnabled: (enabled) => { sidetabEnabled = enabled; },
            rememberOpen: () => {
              sidetabOpenBySession.set(id!, true);
              updateSessionMeta(id!, (meta) => { meta.uiState = { ...meta.uiState, sidetabOpen: true }; });
            },
            setViewMode: (mode) => { sidetabViewMode = mode; },
            setNewMode: () => { sidetabMode = 'new'; },
            clearExpandedWorkspaces: () => expandedWorkspaceIds.clear(),
            toggle: toggleSidetab,
            refreshRows: refreshSidetabRows,
            killSelected: async () => {
              if (!sidetabApi) sidetabApi = await import('./sidetab/list.js');
              refreshSidetabRows();
              const selected = sidetabRows[sidetabSelected];
              if (!selected) return false;
              await ensureSidetabAttachments();
              sidetabAttachments?.kill(selected);
              refreshSidetabRows();
              return true;
            },
            spawnSideAgent: async (agent) => {
              await ensureSidetabAttachments();
              const sessionId = sidetabAttachments!.spawnSideAgent(agent);
              refreshSidetabRows();
              if (sessionId) {
                const index = sidetabRows.findIndex((row) => row.sessionId === sessionId);
                if (index >= 0) sidetabSelected = index;
              }
              return sessionId;
            },
            sendSelectedAgent: async (message) => {
              const row = sidetabRows[sidetabSelected];
              if (!row) return false;
              // An els row (this host's pane, a registered host's, herdr's) is typed into through `els do`, not the PTY manifest.
              const elsAddress = (await import('./sidetab/els-actions.js')).elsAddressOfRow(row);
              if (elsAddress) return (await import('./sidetab/els-actions.js')).sendToElsRow(await elsRowActions(), elsAddress, message);
              await ensureSidetabAttachments();
              return sidetabAttachments!.sendSideAgent(row, message);
            },
            readSelectedAgent: async () => {
              const row = sidetabRows[sidetabSelected];
              if (!row) return undefined;
              const elsAddress = (await import('./sidetab/els-actions.js')).elsAddressOfRow(row);
              if (elsAddress) return (await import('./sidetab/els-actions.js')).readElsRow(await elsRowActions(), elsAddress);
              await ensureSidetabAttachments();
              return sidetabAttachments!.readSideAgent(row);
            },
            sendSelectedAgentKeys: async (names) => {
              const row = sidetabRows[sidetabSelected];
              if (!row) return false;
              await ensureSidetabAttachments();
              return sidetabAttachments!.sendSideAgentKeys(row, names);
            },
            selectedAgentStatus: async () => {
              const row = sidetabRows[sidetabSelected];
              if (!row) return undefined;
              await ensureSidetabAttachments();
              return sidetabAttachments!.sideAgentStatus(row);
            },
            bindWorkspaceSelected: async () => {
              refreshSidetabRows();
              const row = sidetabRows[sidetabSelected];
              if (!row?.spaceId || !row.ptyId || row.kind === 'workspace') return false;
              const parent = sidetabRows.find((candidate) => candidate.kind === 'workspace' && candidate.spaceId === row.spaceId);
              if (!parent) return false;
              await ensureSidetabAttachments();
              try { workspaceInput!.select(parent); workspaceInput!.bind(row); return true; }
              catch { return false; }
            },
            submitWorkspace: async (mode, text) => {
              await ensureSidetabAttachments();
              if (mode === 'sidechat') refreshSidetabRows();
              workspaceInput!.edit(mode, text);
              const sent = await workspaceInput!.submit(mode);
              const spaceId = workspaceInput!.state().activeSpaceId;
              const reply = mode === 'sidechat' && spaceId ? workspaceInput!.conversation(spaceId).at(-1)?.text : undefined;
              return { sent, ...(reply ? { reply } : {}) };
            },
            broadcastWorkspace: async (rowIds, text) => {
              await ensureSidetabAttachments();
              refreshSidetabRows();
              const state = workspaceInput!.state();
              if (!state.activeSpaceId) throw new Error('워크스페이스 PTY를 먼저 결합하세요');
              const { bindWorkspacePty } = await import('../sidetab-core/workspace-input.js');
              const targets = rowIds.map((rowId) => {
                const row = sidetabRows.find((candidate) => candidate.id === rowId);
                if (!row) throw new Error('선택한 PTY 행이 사라졌습니다');
                return bindWorkspacePty(state, row).entries[state.activeSpaceId!]!.target!;
              });
              return workspaceBroadcast!.send(state.activeSpaceId, targets, text);
            },
            addHelp: (...lines) => { activity.push(...lines); },
            setStatus: (message) => { status = message; },
          });
          render();
          continue;
        }
        if (route?.branchHost === 'terminal' && route.branchModule) {
          const branch = await import(route.branchModule) as typeof import('./branches/term/route.js');
          const sessions = options.termSessions ?? {
            list: async () => {
              const { listPty } = await import('../pty-shell/registry.js');
              return listPty().map((handle) => ({
                id: handle.id,
                title: handle.nickname ?? handle.cmd,
                kind: handle.kind,
                status: handle.isAlive() ? 'running' as const : 'exited' as const,
                ...(handle.workdir === undefined ? {} : { cwd: handle.workdir }),
                exitCode: handle.exitCode,
              }));
            },
          };
          await branch.runNextTuiTermBranchRoute(submitted, {
            chatLines: activity,
            setChatScrollOffset: (value) => { scroll = Math.max(0, Math.min(value, maxScroll)); },
            sessions,
          });
          status = 'Enter 전송';
          render();
          continue;
        }
        if (route?.action === 'command' && slashHandlers.has(submitted.slice(1).trim().split(/\s+/)[0] ?? '')) {
          slashContext.chatLines = activity;
          const [command = '', ...args] = submitted.slice('/'.length).trim().split(/\s+/);
          const dispatched = await dispatchSlash(command, args, slashContext);
          if (!dispatched) activity.push('Unknown slash command');
          status = 'Enter 전송';
          render();
          continue;
        }
        if (!route) {
          // TUI-UNKNOWN-SLASH-NOT-SENT: a mistyped «/명령» is answered here, never sent as a paid model turn.
          const { unknownSlashNotice } = await import('./slash/unknown-slash.js');
          const known = routeRegistry.NEXT_TUI_ROUTE_REGISTRY.flatMap((entry) => [...entry.slash, ...entry.slashPrefixes]);
          const notice = unknownSlashNotice(submitted, known);
          if (notice) {
            activity.push(...notice);
            status = 'Enter 전송';
            render();
            continue;
          }
        }
        // A person's turn: an internal turn opened but not yet run gives way, and the door's «last turn» moves.
        wakeup?.gate.port.declined?.('human-turn');
        wakeup?.gate.noteHumanTurn();
        goalContinue?.noteHumanTurn(); agentEvents.resume(); needsHuman.resumed(); clearBlockedNotices();
        finishFirst.noteHumanTurn();
        noteAutopilotHuman();
        humanTurnKeyAt = tuiLastHumanKeyAt();
        personTurnStarted = true;
        // HUMAN-INPUT-FIRST ② — the replayed line is accepted here (a turn, or the seat-stop queue below): off the mirror.
        personLineInFlightClear?.();
        // OBSERVE-TURN-EVENT-LIFECYCLE — 한가 자리에 사람 턴 도착.
        try { emitTurnLife('turn-life:event-arrived', { source: 'human', busy: false, arrivedAt: Date.now() }); } catch { /* observability is fail-open */ }
        // JUD #38658 ⓑ: the seat is stopping — the person's line waits in the queue, no new turn.
        if (seatStopRef.current && !seatStopRef.current.allowsNewTurn()) {
          queue.enqueue(submittedFull);
          status = 'Seat stopping · your input is kept for the next session';
        // CAPSULE-C2 (flag on): a person's Enter takes the door, ahead of an automatic turn that has not started.
        } else if (entryDoor && !entryDoor.reserveHuman()) {
          queue.enqueue(submittedFull);
          status = '작업 중 · 다음 턴으로 대기';
        } else startChatTurn(submittedFull, undefined, { kind: 'human' }); // SEAT-HUMAN-GOAL-PIN ① — 사람 제출 경로는 출처를 명시 전달(미전달은 fail-closed · OP #130461)
      }
      // ELN-TUI-TYPING-LATENCY — a typed or erased character with no picker open is a prompt-only edit (busy fast path).
      promptEditRender = result.action === 'edit' && !slashPicker && !atFileInput.current?.panel;
      render();
    }
  } finally {
    terminalAgentStatus.close();
    saveDisplaySnapshot('exit');
    tuiClosed = true;
    passiveIdle?.stop();
    seatDriveBeat.release(); // SEAT-TUI-SINGLETON-PASSIVE — only removes the lease while it is still ours
    offBackgroundProbe(); // CAPSULE-DONE-WAKES-HAND (JUD #42260 should) — a closed TUI's capsule probe never outlives it
    loopWatchdog.dispose();
    (loopWatchdogWorker as LoopWatchdogWorkerHandle | null)?.dispose(); // assigned in an async callback (TS narrows the let to null)
    if (messageBlockReloadTimer !== null) clearTimeout(messageBlockReloadTimer);
    if (displaySnapshotTimer !== null) clearTimeout(displaySnapshotTimer);
    if (turnElapsedTimer !== null) clearInterval(turnElapsedTimer);
    if (queueIdleTimer !== null) clearInterval(queueIdleTimer);
    clearInterval(personYieldTimer);
    if (autopilotTick !== null) clearInterval(autopilotTick);
    await (handPullProbeStop as (() => Promise<void>) | null)?.();
    if (divertedFeedTick !== null) clearInterval(divertedFeedTick);
    clearInterval(handRaiseTick);
    // MF(r3): TUI 닫힘 → 자리 우편 감시 폴링도 정지(핸들 보존으로 가능). 남으면 messages.db 를 계속 열고 죽은 큐에 notice 를 넣는다.
    seatMailWatcher.stop();
    // REMOTE-SEAT-MAIL-HQ — unsent receipts go to the outbox (the next process replays them).
    try { remoteMail?.client.stop(); } catch { /* fail-soft */ }
    workPullStop?.();
    offSeatStop();
    offSeatModel();
    offSeatInPlace();
    offIdleChildWake();
    offIdleGraphNode();
    offIdleGraphWake();
    offElsGraph();
    eventWatchStop.current?.();
    // #38260 REVIEW-2 ②: the fleet poller ends with this TUI (a re-entry creates its own; no second poller keeps asking).
    fleetSegment.stop();
    llmUsage.stop();
    if (simWatchTimer !== null) clearInterval(simWatchTimer);
    if (sidetabRefreshTimer !== null) clearInterval(sidetabRefreshTimer);
    stopElsFeed();
    if (sidetabChordTimer !== null) clearTimeout(sidetabChordTimer);
    sidetabAttachments?.close();
    elnInput?.close();
    restoreCliStderrSink?.();
    stopElsBuildReporter();
    restoreCliStderrSink = null;
    restoreTuiStderrOwner?.();
    restoreTuiStderrOwner = null;
    // ⌨️ TUI-TYPING-LAG-OBS — 등록 해제·프로브 정리(클래식 대시보드 teardown 과 같은 순서).
    setInputLagProbe(null);
    inputLagProbe.dispose();
    if (residueTimer !== null) clearTimeout(residueTimer);
    loopBranch?.dispose();
    wakeup?.dispose();
    if (wakeup) {
      const { setNextTuiWakeupTool } = await import('../tui-client/next-wakeup.js');
      setNextTuiWakeupTool(null);
    }
    const { setNextSidetabHandler, setNextSidetabIpcEnabled } = await import('../tui-client/local-chat-turn.js');
    publishApproval.dispose();
    shellApproval.dispose();
    harnessAskUser.dispose();
    const { setNextTuiPublishApprovalHandler, setNextTuiShellApprovalHandler, setNextTuiShellApprovalCancelHandler, setNextTuiHarnessAskUserHandler, setNextRunShellCardHandler } = await import('../tui-client/local-chat-turn.js');
    setNextTuiPublishApprovalHandler(null);
    setNextRunShellCardHandler(null);
    setNextTuiShellApprovalHandler(null);
    setNextTuiShellApprovalCancelHandler(null);
    setNextTuiHarnessAskUserHandler(null, null);
    setNextSidetabHandler(null);
    setNextSidetabIpcEnabled(false);
    (await import('../tui-client/local-chat-turn.js')).setNextMemberBoardSessionSource(null);
    turnAbort?.abort();
    // A wedged child must not hold the physical quit behind its own turn promise.
    if (humanQuitRequested) {
      closeTui();
      // The child close below owns cancellation. Never join a stalled turn on the physical quit path.
      void turnDone?.catch(() => {});
    } else await turnDone;
    capsuleSubscription.stop?.();
    capsuleActivitySubscription.stop?.();
    backgroundSubscription.stop?.();
    healthSubscription.stop?.();
    defunctReaper.stop();
    const localChat = await import('../tui-client/local-chat-turn.js');
    const closing = localChat.closeAllLocalChatSessions
      ? localChat.closeAllLocalChatSessions(seatDrive.passive)
      : (id ? localChat.closeLocalChatSession(id) : Promise.resolve());
    if (humanQuitRequested) void closing.catch(() => {});
    else await closing;
    process.stdout.off('resize', render);
    closeTui();
  }
  if (handoffExit && outerElsArmed) process.exitCode = (await import('./els-handoff.js')).runOuterEls();
}
