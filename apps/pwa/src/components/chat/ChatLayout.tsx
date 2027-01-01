'use client';
import { SIDE_CHAT_POLICY, type SentAlong } from '@/lib/side-chat-pages';
import { stopTogetherCards } from '@/lib/together-stop';

import { halfAnswerContinuation } from './half-answer-continuation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode, type ComponentProps } from 'react';
import { MoreHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useCompactMode } from '@/lib/compact-mode';
import { CONDUCTOR_NOTE_EVENT, conductorNoteFor, useConductorTurnMeta } from '@/lib/conductor-view';
import { SHARED_INTO_CHAT_EVENT, type SharedIntoChat } from '@/lib/share-into';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { ChatApprovalsChip } from './ChatApprovalsChip';
import { useHitlDecisions } from '@/components/hitl/hitl-store';
import { MemberProposalCard } from './MemberProposalCard';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { createMemberMiniBoardApi } from '@/lib/member-mini-board-api';
import { hqOutsideNow } from '@/lib/hq-outside-rules';
import { DeployConfirmCard } from './DeployConfirmCard';
import { MobileChatStatus } from './MobileChatStatus';
import { AwayCard } from './AwayCard';
import type { ShellActivitySnapshot } from '@/components/shell/activity-snapshot';
import { DraftInChat, SayInChat, TakeToDesign } from './blocks/ChatChoices';
import { takeToDesign } from '@/lib/design/take-to-design';
import type { Choices } from '@/lib/choices';
import { ChatHistory } from './ChatHistory';
import { AppQuestionSubmit } from './blocks/AppQuestionCard';
import { DashboardCardGrid } from './DashboardCardGrid';
import { ProjectKnowledgeAside } from './ProjectKnowledgeAside';
import { ChatPlacePanel } from './ChatPlacePanel';
import { ElanStage } from './ElanStage';
import { TeamLine } from './TeamLine';
import { bareSentence } from '../../../../../src/kit/team-run/view';
import { CHAT_STOP_EVENT, stopBrowserWaitForMessage } from '@/lib/browser-activity';
import { stopAnswer, untilStopped, type Began } from '@/lib/chat-stop';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { projectTabs } from '@/lib/project-living';
import { ChatInput } from './ChatInput';
import { ContextRoom } from './ContextRoom';
import { OwnToolServersButton } from '../settings/OwnToolServers';
import { SideQuestion, SideQuestionButton } from './SideQuestion';
import { namedWeaveEdit, undoWeaveEdit } from './weave-named-edit';
import { pushWeaveDraftBlock } from '@/lib/chat-runtime';
import { ChatQueueChips } from './ChatQueueChips';
import { interimFindings } from '@/lib/interim-findings';
import { randomId } from '@/lib/random-id';
import { CHAT_QUEUE_LIMIT, clearChatQueue, dequeueChat, enqueueChat, holdChats, nextChats, removeChat, type ChatQueueEntry } from '@/lib/chat-queue';
import { handOverHeld, heldHere, heldKey, heldOfFrame, keepHeldHere, readHeldChats, removeHeldChats, type HeldChat } from '@/lib/chat-held';
import { ChatDropOverlay } from './ChatDropOverlay';
import { nextDropOverlay, type DropOverlayState } from '@/lib/drop-overlay';
import { isBareWebChatOrigin } from '@/lib/daemon-config';
import { noLiveLine } from '@/lib/hq-outside';
import { useChatAfterLock } from '@/lib/use-chat-after-lock';
import { dispatchHudSegmentEnvelope } from '@/lib/chat-runtime';
import { restorableChatMessages, sentPicture, storedUserNumber } from '@/lib/session-restore';
import { useTogetherCatchUp } from '@/lib/use-together-catch-up';
import { changedFilesSinceMessage, SessionsStoreApi } from '@/lib/sessions-store-api';
import { catchUpMessages, LINE_LOST, lineBack, putHistoryBefore, reopenWhenLost } from '@/lib/acp-reopen';
import { chatProjectId, generateSessionId, projectSessionId, followSessionInAddress } from '@/lib/daemon-session';
import { SHARE_PREFILL_KEY, writeSharePrefill } from '@/lib/share-prefill';
import { HOME_CHAT_SUBMIT_PARAM, homeChatSentAt, takeHomeChatSubmit } from '@/lib/home-chat-submit';
import { DebugTapDrawer, type DebugTapLine } from './blocks/DebugTapDrawer';
import { applyFeedbackEnvelope } from '@/lib/feedback-block-accumulator';
import {
  dispatchMeta,
  isInAppMetaCommand,
  isMetaCommand,
  newMetaMessage,
  newUserMessage,
  runAcpForeignTurnObserver,
  runChatTurnAcp,
  runChatTurnObserver,
  runChatTurnStreaming,
  isIncompleteChatStopReason,
  type ChatBlock,
  type ChatMessage,
  type ChatRuntimeContext,
} from '@/lib/chat-runtime';
import { AskQuestionSheet } from '@/components/ask-user-question/AskQuestionSheet';
import { useAskQuestion } from '@/components/ask-user-question/use-ask-question';
import { ToolApprovalSheet } from '@/components/tool-approval/ToolApprovalSheet';
import { useToolApproval } from '@/components/tool-approval/use-tool-approval';
import { deployConfirmation } from '@/lib/chat-deploy';
import type { AcpConnection, AcpFrame } from '@/lib/daemon-client';
import type { AskUserQuestionResult } from '@/lib/elanous-ask-extensions';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { settleAgentStatuses } from '@/lib/agent-status-now';
import { debugLog, setDebugForwardFallback } from '@/lib/debug';
import { markChatDone, markChatRunning } from '@/lib/running-chats';
import { reduceTurnBusyBanner, type TurnBusyBanner } from '@/lib/turn-busy';
import { uploadAttachment, uploadAttachments, type AttachmentMeta } from '@/lib/upload-attachment';
import { useChatDrawing } from '@/lib/use-chat-drawing';
import { isDrawn } from '@/lib/draw-door';
import { useChatUploads } from '@/lib/chat-uploads';
import { loadSnapshot, saveSnapshot, snapshotKey } from '@/lib/snapshot';
import { takeDraftAlong } from '@/lib/chat-draft';
import { useReading } from '@/lib/use-read-place';
import { parsePlace, type ReadPlace } from '../../../../../src/maturity/read-place';
import { UploadsWaiting } from './UploadsWaiting';
import { acknowledgeSharedPayloadFiles, takeSharedPayload } from '@/lib/share-target-store';
import { cardFollowupStorage, forgetCardFollowup, isCardRequest, readPendingCardFollowups, rememberCardFollowup, startCardFollowup, waitCardFollowup } from '@/lib/card-followup-client';
import { extractClipboardFiles, extractDroppedFiles, extractPickedFiles, hasDroppedFiles, type ChatFileExtraction } from '@/lib/chat-paste-drop';
import {
  buildPromptUserContentFromAttachments,
  isImageAttachment,
  isLectureNoteAttachment,
  fetchLectureNote,
  isProviderUserMessageVisionCapable,
} from '@/lib/attachment-content';
import { NEXUS_URL_MISSING } from '@/lib/nexus-url-missing';
import { GoalDraftCard, type GoalDraftAccept } from '@/components/goal/GoalDraftCard';
import { ChatGoalRun } from '@/components/goal/GoalRunCard';
import { draftGoal, goalRunOf, goalStartedIn as goalStartedOnDevice, markGoalStarted, moveGoal, rememberGoalRun, startGoal, type StartedGoal } from '@/lib/goal-entry';
import { startInProject } from '@/lib/new-project';
import type { DraftAnswer, EntryProject } from '../../../../../src/copilot/entry';
import { applyBrowserSelection, BROWSER_SELECTION_EVENT, browserSelectionNote } from '@/lib/browser-selection-chip';
import { noteToText } from '../../../../../src/share/shared-thing';
import { composeTurnText, formatLocalNote, ingestLocalNotes, isLocalNoteId, LOCAL_NOTE_LIMIT_NOTICE, type LocalNote } from '@/lib/local-note-attach';
import { answerFailureWords, failureKindOf } from '@/lib/answer-failure';
import { useKorean, useWords } from '@/lib/screen-words';
import { createChatScreenEntry, type ScreenStartPrompt } from '@/lib/chat-screen-entry';
import { takeFromLook } from '@/lib/look-to-skydive';
import { ScreenStartCard } from './ScreenStartCard';
import { SpeakingNow } from './SpeakingNow';
import { answerSpoken, chatWasSpokenTo, takeSpoken } from '@/voice/spoken-answers';
import { samePane } from '@/lib/desktop-work-embed';
import { forgetPendingSideAnswer, rememberPendingSideAnswer, restorePendingSideAnswers } from '@/lib/side-answer-persistence';
import { namesFor } from '@/lib/bot-called';
import { useChatBot } from '@/lib/use-chat-bot';
import { takeBotAlong } from '@/lib/chat-persona';

// A route remount can create a new ChatLayout while the previous instance is
// still uploading the same Share Target payload. Keep one handoff active per
// id for the lifetime of this document; a full reload ends the old request.
const activeShareHandoffs = new Set<string>();
const UPLOAD_LIMIT_MS = 180_000; // wait-reason: 10 MB over a weak phone line; after it the person is asked, not left waiting
const SHARE_ATTACHMENTS_KEY = 'elanous.pwa.shareAttachments';

function readStagedShareAttachments(): AttachmentMeta[] {
  if (typeof window === 'undefined') return [];
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(SHARE_ATTACHMENTS_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is AttachmentMeta => entry !== null && typeof entry === 'object'
      && typeof entry.id === 'string' && typeof entry.filename === 'string'
      && typeof entry.mediaType === 'string' && typeof entry.size === 'number'
      && typeof entry.downloadUrl === 'string');
  } catch { return []; }
}

function mergeAttachments(existing: readonly AttachmentMeta[], incoming: readonly AttachmentMeta[]): AttachmentMeta[] {
  const byId = new Map(existing.map((entry) => [entry.id, entry]));
  for (const entry of incoming) byId.set(entry.id, entry);
  return [...byId.values()];
}

function saveStagedShareAttachments(entries: readonly AttachmentMeta[]): void {
  if (typeof window === 'undefined') return;
  if (entries.length === 0) window.sessionStorage.removeItem(SHARE_ATTACHMENTS_KEY);
  else window.sessionStorage.setItem(SHARE_ATTACHMENTS_KEY, JSON.stringify(entries));
}

function acknowledgeShareAttachmentIds(ids: readonly string[]): void {
  if (ids.length === 0 || typeof window === 'undefined') return;
  const submitted = new Set(ids);
  saveStagedShareAttachments(readStagedShareAttachments().filter((entry) => !submitted.has(entry.id)));
}

function acknowledgeSubmittedShareAttachments(entries: readonly AttachmentMeta[]): void {
  acknowledgeShareAttachmentIds(entries.map((entry) => entry.id));
}

function restoreStagedShareAttachments(previous: readonly AttachmentMeta[], candidates: readonly AttachmentMeta[]): AttachmentMeta[] {
  const candidateIds = new Set(candidates.map((entry) => entry.id));
  return mergeAttachments(previous, readStagedShareAttachments().filter((entry) => candidateIds.has(entry.id)));
}

export interface ChatLayoutProps {
  /** The daemon corrected this conversation's id; keep its mounted transcript. */
  onSessionAdopt?: (id: string) => void;
  /** Compact header's conversation navigation, supplied by the standalone chat panel. */
  leading?: ReactNode;
  mobileSimple?: boolean;
  mobileActivity?: ShellActivitySnapshot;
  conversationButton?: ReactNode;
  /** The question that waits in this chat, for a page that lies over it (the list); null when none does. */
  onQuestion?: (waiting: ChatQuestion | null) => void;
}

/** What a page over the chat needs to put the same card in front of the person. */
export type ChatQuestion = { readonly tool: ComponentProps<typeof ToolApprovalSheet> } | { readonly deploy: ComponentProps<typeof DeployConfirmCard> };

type WaitingGoalDraft = { owner: object; session: string | null; text: string; draft: Extract<DraftAnswer, { kind: 'goal' }>; projects: EntryProject[] };
// A completed card belongs to the connection and conversation, not a particular ChatLayout mount.
const waitingGoalDrafts = new WeakMap<object, { baseUrl: string; token: string | undefined; cards: Map<string, WaitingGoalDraft> }>();
const waitingGoalEvents = new EventTarget();
function waitingGoals(client: object, baseUrl: string, token: string | undefined): Map<string, WaitingGoalDraft> {
  let scope = waitingGoalDrafts.get(client);
  if (!scope || scope.baseUrl !== baseUrl || scope.token !== token) {
    scope = { baseUrl, token, cards: new Map() };
    waitingGoalDrafts.set(client, scope);
  }
  return scope.cards;
}

const isLost = (acp: AcpConnection): boolean => acp.state === 'CLOSED' || acp.state === 'FAILED';

const UNSURE_SENT = 'The connection was lost, and it is not certain that this message was sent. It is in the list again and goes only when you press «Send».';

export function ChatLayout(props: ChatLayoutProps = {}) {
  const memberNexus = useOptionalNexusClient();
  const memberBoardApi = useMemo(() => memberNexus && !hqOutsideNow() ? createMemberMiniBoardApi(memberNexus.baseUrl) : null, [memberNexus?.baseUrl]);
  const { compact } = useCompactMode();
  const korean = useKorean();
  const words = useWords(), wordsRef = useRef(words); wordsRef.current = words;
  const [moreOpen, setMoreOpen] = useState(false);
  // One thing at a time above the message box: what waits to be sent, or the side question.
  const [shownAbove, setShownAbove] = useState<'queue' | 'side' | null>(null);
  // HQ-MENU — the headquarters answers its approvals on its own page. Everywhere else this chat is their only web view, so
  // the chip stays; until the daemon has said which of the two this screen is, neither is assumed and nothing is drawn.
  const { loaded: whereKnown, headquarters } = useHitlDecisions();
  const ownApprovals = whereKnown && !headquarters;
  const [actionsOpen, setActionsOpen] = useState(false);
  const [approvalCount, setApprovalCount] = useState(0);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!moreRef.current || !moreRef.current.contains(event.target as Node)) setMoreOpen(false);
    };
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onEscape);
    };
  }, [moreOpen]);
  useEffect(() => { if (!compact) setMoreOpen(false); }, [compact]);
  const { client, config, sessionId, setSessionId, daemonAvailable } = useDaemon();
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const goalCards = waitingGoals(client, config.baseUrl, config.token);
  const [contextReport, setContextReport] = useState<{ session: string; used: number; size: number | null } | null>(null);
  const [contextBreakdown, setContextBreakdown] = useState<{ session: string; items: Array<{ key: string; tokens: number }> } | null>(null);
  const [requestUsage, setRequestUsage] = useState<{ session: string; input?: number; output?: number; cacheRead?: number; cacheWrite?: number } | null>(null);
  useEffect(() => { setContextReport(null); setContextBreakdown(null); setRequestUsage(null); }, [sessionId]);
  const receiveContextUsage = useCallback((frame: { params?: unknown }) => {
    const params = frame.params as { sessionId?: unknown; update?: Record<string, unknown> } | undefined;
    if (!sessionId || params?.sessionId !== sessionId || !params.update) return;
    const update = params.update;
    if (update.sessionUpdate === 'agent_thought_chunk') {
      const content = update.content as { type?: unknown; text?: unknown } | undefined;
      if (content?.type !== 'text' || typeof content.text !== 'string' || !content.text.startsWith('[elanous/ui/usage] ')) return;
      try {
        const lines = content.text.split('\n');
        const id = lines[0]!.slice('[elanous/ui/usage] '.length);
        if (!id || lines.length !== 3 || lines[2] !== `<<elanous-ui-end ${id}>>`) throw new Error('invalid usage envelope');
        const payload = JSON.parse(lines[1]!) as Record<string, unknown>;
        if (!payload || payload.id !== id) throw new Error('invalid usage payload');
        const number = (n: unknown): number | undefined => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
        setRequestUsage({ session: sessionId, input: number(payload.inputTokens), output: number(payload.outputTokens), cacheRead: number(payload.cacheReadInputTokens), cacheWrite: number(payload.cacheCreationInputTokens) });
      } catch { setRequestUsage(null); }
      return;
    }
    if (update.sessionUpdate !== 'usage_update') return;
    const rawBreakdown = update.breakdown && typeof update.breakdown === 'object' && !Array.isArray(update.breakdown)
      ? Object.entries(update.breakdown as Record<string, unknown>)
          .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isSafeInteger(entry[1]) && entry[1] >= 0)
          .map(([key, tokens]) => ({ key, tokens }))
      : [];
    setContextBreakdown(rawBreakdown.length > 0 ? { session: sessionId, items: rawBreakdown } : null);
    const { used, size } = update;
    if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 0) {
      setContextReport(null);
      return;
    }
    setContextReport({ session: sessionId, used, size: typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : null });
  }, [sessionId]);
  const conductorTurnMeta = useConductorTurnMeta();
  // DESKTOP-PROJECT-CHAT-BIND — arriving at /chat?project=<id> (e.g. the Project panel's «Back to chat», a client-side
  // navigation, so the provider already holds the general conversation) switches to that project's own conversation.
  useEffect(() => {
    const project = chatProjectId();
    if (!project) return;
    const projectSession = projectSessionId(project);
    if (projectSession !== sessionId) setSessionId(projectSession);
    debugLog('webterm.chat.project-session', { project, sessionId: projectSession });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival on the page
  }, []);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [restoredSession, setRestoredSession] = useState<string | null>(null);
  const [readTo, setReadTo] = useState<ReadPlace | null>(null);
  const reading = useReading(sessionId ?? '', !!sessionId && restoredSession === sessionId, readTo, (path, init) => client.fetchResponse(path, init));
  const shell = useDesktopShell();
  useEffect(() => {
    if (!shell.desktop) return;
    const receive = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (typeof detail?.id !== 'string' || typeof detail.text !== 'string') return;
      let browserLink = '';
      if (typeof detail.browserUrl === 'string') {
        try {
          const url = new URL(detail.browserUrl);
          if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
            browserLink = `\n\n[Open the certificate step in your browser](<${url.href}>)`;
          }
        } catch { /* A malformed address does not prevent the report from appearing. */ }
      }
      const id = `m-browser-rfp-${detail.id}`;
      const text = detail.text + browserLink;
      setMessages((prev) => prev.some((message) => message.id === id) ? prev : [...prev, {
        id, role: 'assistant', text, timestamp: Date.now(),
      }]);
      event.preventDefault();
    };
    window.addEventListener('elanous:browser-rfp-result', receive);
    return () => window.removeEventListener('elanous:browser-rfp-result', receive);
  }, [shell.desktop]);
  // DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT — a conductor result (cells.summary · cells.send) joins the conversation it was made
  // in; another open conversation ignores it.
  useEffect(() => {
    const receive = (event: Event): void => {
      const note = conductorNoteFor((event as CustomEvent).detail, sessionId);
      if (!note) return;
      setMessages((prev) => prev.some((message) => message.id === note.id) ? prev : [...prev, { id: note.id, role: 'assistant', text: note.text, timestamp: Date.now() }]);
    };
    window.addEventListener(CONDUCTOR_NOTE_EVENT, receive);
    return () => window.removeEventListener(CONDUCTOR_NOTE_EVENT, receive);
  }, [sessionId]);
  const [projectBinding, setProjectBinding] = useState<{ session: string; project: string } | null>(null);
  const [projectTab, setProjectTab] = useState('Chat');
  useEffect(() => {
    let active = true;
    setProjectBinding(null); setProjectTab('Chat');
    if (!shell.desktop || !sessionId) return () => { active = false; };
    void client.fetchJson<{ meta?: { projectId?: string } }>(`/v1/sessions/store/${encodeURIComponent(sessionId)}?ifExists=1`)
      .then((result) => {
        const fromUrl = chatProjectId();
        const project = result.meta?.projectId || (!result.meta && fromUrl && projectSessionId(fromUrl) === sessionId ? fromUrl : undefined);
        if (active && project) setProjectBinding({ session: sessionId, project });
      }).catch(() => {});
    return () => { active = false; };
  }, [client, sessionId, shell.desktop]);
  const livingProject = projectBinding?.session === sessionId ? projectBinding.project : null;
  const [composerPrefill, setComposerPrefill] = useState<{ text: string; id: number; replace?: boolean; restore?: boolean; takeBack?: boolean }>();
  const backInFlight = useRef(false);
  const [backBusy, setBackBusy] = useState(false);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const shareHandoffRef = useRef<string | null>(null);
  const shareMountedRef = useRef(false);
  const [shareRetryId, setShareRetryId] = useState<string | null>(null);
  const [shareRetryFiles, setShareRetryFiles] = useState<string[]>([]);
  const [shareRetryNonce, setShareRetryNonce] = useState(0);
  const [pending, setPending] = useState(false);
  const [queue, setQueue] = useState<ChatQueueEntry[]>([]);
  const [waitingForConnection, setWaitingForConnection] = useState(false);
  const queueRef = useRef<ChatQueueEntry[]>([]);
  const queueSessionRef = useRef(sessionId);
  const currentSessionRef = useRef(sessionId);
  const adoptedSessionRef = useRef<string | null>(null);
  const sessionGenerationRef = useRef(0);
  const nextQueueId = useRef(0);
  const activeTurns = useRef(new Set<string | null>());
  const turnActiveRef = {
    get current() { return activeTurns.current.has(currentSessionRef.current); },
    set current(active: boolean) {
      if (active) activeTurns.current.add(currentSessionRef.current);
      else activeTurns.current.delete(currentSessionRef.current);
    },
  };
  const [turnCompleted, setTurnCompleted] = useState<{ generation: number; sessionId: string | null } | null>(null);
  // Hide the previous session's chips even in the first committed render.
  // Only change the queue and its generation after the new session commits.
  const visibleQueue = queueSessionRef.current !== sessionId && adoptedSessionRef.current !== sessionId ? [] : queue;
  // STOP-KEEPS-THE-WAITING-MESSAGES — what the service holds for this conversation, of every window. One that is on its way again stands in the queue.
  const [serviceHeld, setServiceHeld] = useState<{ session: string | null; rows: HeldChat[] }>({ session: null, rows: [] });
  const heldRows = serviceHeld.session === sessionId ? serviceHeld.rows.filter((row) => !visibleQueue.some((entry) => entry.heldId === row.id || (entry.held && heldKey(entry) === row.id))) : [];
  // An emptied list is closed: the next message that waits does not open it by itself. After a Stop it opens: what was not sent is seen.
  const waits = visibleQueue.length + heldRows.length > 0, holds = heldRows.length > 0 || visibleQueue.some((entry) => entry.held);
  useEffect(() => { if (!waits) setShownAbove((shown) => shown === 'queue' ? null : shown); }, [waits]);
  useEffect(() => { if (holds) setShownAbove('queue'); }, [holds]);
  useLayoutEffect(() => {
    currentSessionRef.current = sessionId;
    if (queueSessionRef.current === sessionId) return;
    if (adoptedSessionRef.current !== sessionId && !(waitingForConnection && !queueSessionRef.current && sessionId)) {
      sessionGenerationRef.current++;
      queueRef.current = heldHere(sessionId);
      nextQueueId.current = Math.max(nextQueueId.current, ...queueRef.current.map((entry) => entry.id));
      setQueue(queueRef.current);
      setWaitingForConnection(false);
      setMessages([]);
      if (cardFollowupControllerRef.current) setPending(false);
    }
    queueSessionRef.current = sessionId;
    adoptedSessionRef.current = null;
  }, [sessionId]);
  const updateQueue = (next: ChatQueueEntry[]): void => {
    queueRef.current = next;
    setQueue(next);
    const way = onTheWay.current;
    keepHeldHere(currentSessionRef.current, way && way.session === currentSessionRef.current ? [...next, way.entry] : next);
  };
  /** A held message of this page that is being sent. Nobody sees it in the list meanwhile, but the tab still keeps it. */
  const onTheWay = useRef<{ session: string | null; entry: ChatQueueEntry } | null>(null);
  /** Take the next one out of the queue to send it. */
  const setOut = (entry: ChatQueueEntry | undefined, rest: ChatQueueEntry[]): void => {
    if (entry?.was) onTheWay.current = { session: currentSessionRef.current, entry: entry.was };
    updateQueue(rest);
  };
  const wentOut = (): void => {
    const way = onTheWay.current;
    if (!way) return;
    onTheWay.current = null;
    if (way.session === currentSessionRef.current) updateQueue(queueRef.current);
    else keepHeldHere(way.session, heldHere(way.session).filter((entry) => entry.id !== way.entry.id));
  };
  /** It did not go out: it stands in its old place again. `answered`: the service said no, so the next try is a new one. */
  const standsAgain = (answered = false): void => {
    const way = onTheWay.current;
    if (!way) return;
    onTheWay.current = null;
    const { sendId, ...entry } = way.entry;
    // Another conversation is open: this one is still in the store of its own.
    if (way.session === currentSessionRef.current) updateQueue([...queueRef.current, answered || !sendId ? entry : way.entry].sort((a, b) => a.id - b.id));
  };
  // The page was read again: what this tab still held itself stands there again. (The first render is the same on the server.)
  useEffect(() => {
    const kept = heldHere(currentSessionRef.current);
    if (kept.length && !queueRef.current.length) { nextQueueId.current = Math.max(nextQueueId.current, ...kept.map((entry) => entry.id)); updateQueue(kept); }
  }, []);
  /** Give the service what this page holds. It stays on the page when the service does not take it. */
  const handOver = async (): Promise<void> => {
    const line = acpRef.current, session = currentSessionRef.current;
    if (!line || !session) return;
    try {
      const done = await handOverHeld(line, session, queueRef.current);
      if (!done || currentSessionRef.current !== session) return;
      setServiceHeld({ session, rows: done.held });
      // Sent or removed here while the list was on its way: the service lets it go too.
      const decided = done.taken.filter((id) => !queueRef.current.some((entry) => entry.held && heldKey(entry) === id));
      updateQueue(queueRef.current.filter((entry) => !(entry.held && done.taken.includes(heldKey(entry)))));
      dropHeld(decided);
    } catch (error) { debugLog('webterm.chat.held.kept-here', { reason: String(error) }); }
  };
  const holdQueue = (): void => {
    const next = holdChats(queueRef.current);
    updateQueue(next);
    if (next.length) void handOver();
  };
  const backToMessage = async (index: number): Promise<void> => {
    if (backInFlight.current || pending || turnActiveRef.current || nextChats(queueRef.current).length || !sessionId || restoredSession !== sessionId) return;
    if (pendingAttachments.length) { toast.error('Remove attachments before restarting from a message.'); return; }
    const snapshot = messagesRef.current;
    const selected = snapshot[index];
    if (!selected || selected.role !== 'user' || !selected.text.trim()) return;
    backInFlight.current = true;
    setBackBusy(true);
    try {
      const original = await client.fetchJson<{ messages?: { role: string; content: unknown; toolName?: unknown; toolArgs?: unknown; toolFailure?: unknown }[] }>(`/v1/sessions/store/${encodeURIComponent(sessionId)}?ifExists=1`);
      if (!Array.isArray(original.messages)) throw new Error('Could not read the original conversation');
      const beforeUser = storedUserNumber(original.messages, snapshot, index);
      if (beforeUser === null) throw new Error('The conversation changed. Reload it before restarting.');
      if (currentSessionRef.current !== sessionId || messagesRef.current !== snapshot || turnActiveRef.current) return;
      const changedFiles = changedFilesSinceMessage(original.messages, beforeUser, snapshot.slice(index));
      const confirmBase = words('Start again from this message? The current input will be replaced. The original conversation remains in your history.');
      const confirmPrompt = changedFiles.length > 0
        ? `${confirmBase}\n\n${words('Files changed since this message are kept on disk:')} ${changedFiles.join(', ')}`
        : confirmBase;
      if (!window.confirm(confirmPrompt)) return;
      const result = await new SessionsStoreApi(client).fork(sessionId, { beforeUser });
      if (!result.ok || !result.id || typeof result.draft !== 'string' || result.draft !== selected.text) throw new Error('Could not prepare the selected message');
      if (currentSessionRef.current !== sessionId || messagesRef.current !== snapshot || turnActiveRef.current) return;
      const keptFiles = Array.from(new Set([...(result.changedFiles ?? []), ...changedFiles]));
      if (keptFiles.length > 0) toast.info(`${words('Files changed since this message are kept on disk:')} ${keptFiles.join(', ')}`);
      // The page remounts this view for another conversation, which would lose the message put back in the input.
      props.onSessionAdopt?.(result.id);
      setSessionId(result.id);
      setComposerPrefill(previous => ({ text: result.draft!, id: (previous?.id ?? 0) + 1, replace: true }));
    } catch (error) {
      if (currentSessionRef.current === sessionId) toast.error(error instanceof Error ? error.message : 'Could not restart the conversation');
    } finally {
      backInFlight.current = false;
      setBackBusy(false);
    }
  };
  const [turnBusyBanner, setTurnBusyBanner] = useState<TurnBusyBanner | null>(null);
  // Phase B-3 (PWA chat streaming · 2026-05-06) — Stop button + Esc
  // abort wire. Holds the AbortController for the in-flight turn so
  // the user can cancel mid-stream; null when no turn is running.
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const streamTurn = useRef<{ began: Promise<Began>; resolve: (began: Began) => void; token: string; stopping: boolean; request: AbortController } | null>(null);
  const [observedTurnSession, setObservedTurnSession] = useState<string | null>(null);
  const observingTurn = sessionId !== null && observedTurnSession === sessionId;
  // WT-N-1b/2b — attachment queue: each upload via Camera/File buttons
  // pushes its meta here; submit drains it into the user text and the
  // message body so the LLM sees both the path list and any caption.
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentMeta[]>([]);
  // Bare origin: note bodies are read + masked in the browser (no /v1/attachments there).
  const localNoteText = useRef(new Map<string, string>());
  useEffect(() => {
    shareMountedRef.current = true;
    return () => { shareMountedRef.current = false; };
  }, []);
  useEffect(() => {
    const retry = (): void => setShareRetryNonce((value) => value + 1);
    window.addEventListener('elanous:pwa-share-retry', retry);
    return () => window.removeEventListener('elanous:pwa-share-retry', retry);
  }, []);
  // The service worker hands Share Target payloads straight to Chat, so
  // `/share` does not need to remain a separate screen.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const sharedId = params.get('shared') ?? window.sessionStorage.getItem('elanous.pwa.shareHandoffId');
    const text = [params.get('title'), params.get('text'), params.get('url')]
      .filter((part): part is string => Boolean(part?.trim()))
      .map((part) => part.trim())
      .join('\n\n');
    if (!sharedId && !text) return;
    const handoffKey = sharedId ? `shared:${sharedId}` : `text:${text}`;
    if (shareHandoffRef.current === handoffKey || (sharedId && !config.baseUrl)) return;
    if (sharedId && activeShareHandoffs.has(sharedId)) return;
    shareHandoffRef.current = handoffKey;
    if (sharedId) activeShareHandoffs.add(sharedId);
    if (sharedId) {
      try { window.sessionStorage.setItem('elanous.pwa.shareHandoffId', sharedId); } catch { /* Keep the URL as the retry source. */ }
    }
    let retryNeeded = false;
    void (async () => {
      try {
      // Treat URL title/text/url shares like the service-worker handoff: the
      // composer consumes this only when it has no restored or typed draft.
      if (text) writeSharePrefill(text);
      if (sharedId) {
        const payload = await takeSharedPayload(sharedId, { drain: false });
        if (!payload) {
          toast.error(words('The shared file was not found. Share it again.'));
          if (shareMountedRef.current) setShareRetryFiles([words('Shared file')]);
          retryNeeded = true;
        } else {
          if (payload.combinedText) writeSharePrefill(payload.combinedText);
          if (payload.files.length > 0) {
            const results = await uploadAttachments(payload.files.map((file) => ({ file, filename: file.name })), {
              baseUrl: config.baseUrl,
              ...(config.token ? { token: config.token } : {}),
            });
            const uploaded: AttachmentMeta[] = [];
            const acknowledged: string[] = [];
            const failedNames: string[] = [];
            results.forEach((result, index) => {
              if (result.ok) {
                uploaded.push(result.meta);
                const fileKey = payload.fileKeys[index];
                if (fileKey) acknowledged.push(fileKey);
              } else {
                failedNames.push(payload.files[index]?.name ?? words('File {number}', { number: index + 1 }));
              }
            });
            if (uploaded.length > 0) {
              saveStagedShareAttachments(mergeAttachments(readStagedShareAttachments(), uploaded));
              await acknowledgeSharedPayloadFiles(sharedId, acknowledged);
              window.dispatchEvent(new Event('elanous:pwa-share-attachments'));
              toast.success(uploaded.length === 1 ? words('The shared file is attached.') : words('{count} shared files are attached.', { count: uploaded.length }));
            } else {
              await acknowledgeSharedPayloadFiles(sharedId, []);
            }
            if (failedNames.length > 0) {
              retryNeeded = true;
              if (shareMountedRef.current) setShareRetryFiles(failedNames);
              toast.error(words('Not uploaded: {names}. The files are kept.', { names: failedNames.join(', ') }));
            }
          } else {
            await acknowledgeSharedPayloadFiles(sharedId, []);
          }
        }
      }
      if (retryNeeded) {
        if (shareMountedRef.current) setShareRetryId(sharedId);
        shareHandoffRef.current = null;
      } else {
        if (shareMountedRef.current) {
          setShareRetryId(null);
          setShareRetryFiles([]);
        }
        if (sharedId) {
          try { window.sessionStorage.removeItem('elanous.pwa.shareHandoffId'); } catch { /* Query cleanup still applies. */ }
        }
      }
      if (shareMountedRef.current) {
        const cleanUrl = new URL(window.location.href);
        for (const key of ['title', 'text', 'url']) cleanUrl.searchParams.delete(key);
        if (!retryNeeded) cleanUrl.searchParams.delete('shared');
        window.history.replaceState(window.history.state, '', cleanUrl);
      }
      } catch (error) {
        retryNeeded = true;
        shareHandoffRef.current = null;
        if (shareMountedRef.current) {
          setShareRetryId(sharedId);
          setShareRetryFiles([words('Shared file')]);
        }
        toast.error(words('The shared files could not be taken in: {why}', { why: error instanceof Error ? error.message : String(error) }));
      } finally {
        if (sharedId) {
          activeShareHandoffs.delete(sharedId);
          if (retryNeeded && !shareMountedRef.current) window.dispatchEvent(new Event('elanous:pwa-share-retry'));
        }
      }
    })();
  }, [config.baseUrl, config.token, shareRetryNonce]);
  const cardFollowupControllerRef = useRef<AbortController | null>(null);
  const cardFollowupOwnerRef = useRef<string | null>(null);
  useEffect(() => () => {
    if (cardFollowupOwnerRef.current !== currentSessionRef.current) cardFollowupControllerRef.current?.abort();
  }, [sessionId]);
  useEffect(() => () => { cardFollowupControllerRef.current?.abort(); }, []);
  const [dropOverlay, setDropOverlay] = useState<DropOverlayState>({ visible: false, depth: 0 });

  useEffect(() => {
    const onDragEnd = (): void => setDropOverlay((state) => nextDropOverlay(state, 'end', false));
    window.addEventListener('dragend', onDragEnd);
    return () => window.removeEventListener('dragend', onDragEnd);
  }, []);

  // Phase B-4 follow-up — local turn dedupe ref. The observer
  // (mounted on the same sessionId) sees the same SSE wire that the
  // local POST stream consumes; the ref tells the observer to drop
  // events while the local handler is mid-stream so we don't render
  // two placeholders for the same turn. Set on POST start, cleared
  // in the finally block. Use a ref (not state) because the
  // observer's dedupe gate fires inside an SSE callback that
  // captured the closure at mount time — state reads would be stale.
  const localTurnInFlightRef = useRef(false);
  // CHAT-ANSWER-STANDS-ONCE — the messages of this page whose whole answer came on the line that asked. One whose line broke is not among them.
  const answeredHere = useRef(new Set<string>());
  const localTurnControllerRef = useRef<AbortController | null>(null);
  // CV-1 (PLAN v1.2 §5 · 2026-05-07) — SSE observer's active foreign
  // placeholder id. The ACP foreign-turn observer reads this to drop
  // ACP fanout when the SSE path is already mirroring a foreign chat
  // tab's turn (cross-tab dual placeholder avoidance). Set inside SSE
  // onPlaceholder, cleared in onFinalize/onError. Webterm `:agent`
  // turns never set this (they don't fanout to chatEventBus), so ACP
  // listener owns those exclusively.
  const remoteSseTurnPlaceholderRef = useRef<string | null>(null);
  // CV-1b (2026-05-07) — long-lived ACP connection ref. The CV-1a
  // useEffect mounts the WebSocket on sessionId/baseUrl change; the ref
  // exposes the live instance to handleSubmit so chat's self-turn
  // routes via `runChatTurnAcp` (ACP `session/prompt` RPC + chunks
  // listener) instead of REST `/v1/prompt/stream`. cleanup nulls it.
  const acpRef = useRef<ReturnType<typeof client.connectAcp> | null>(null);
  // CHAT-RECONNECTS-ITSELF — a lost connection is opened again: approval cards and other devices' answers come only through it.
  const [acpRound, setAcpRound] = useState(0);
  const lostRef = useRef<{ sessionId: string | null; attempt: number; cutOff: string | null }>({ sessionId: null, attempt: 0, cutOff: null });
  /** The ear of an own answer whose line was lost. The page and the turn share the next line, which keeps each ear once. */
  const cutTurn = useRef<{ sessionId: string; receive: (frame: AcpFrame) => void } | null>(null);
  /** What was said meanwhile is added when that answer has ended: until then nobody knows whether the store has it. */
  const catchUp = useRef<{ run: () => void; waits: boolean } | null>(null);
  const pageGone = useRef(false);
  useEffect(() => { pageGone.current = false; return () => { pageGone.current = true; }; }, []);
  // M4 of PLAN-ask-user-question-cross-surface-2026-05-13 — mirror the
  // acpRef into state so the AskQuestion hook re-registers its handlers
  // when the connection is replaced (reconnect path). useAskQuestion is
  // a React hook that needs a dep — `acpRef.current` is stale within
  // useEffect bodies.
  const [acpForAsk, setAcpForAsk] = useState<AcpConnection | null>(null);
  const [screenStartPrompt, setScreenStartPrompt] = useState<ScreenStartPrompt | null>(null);
  const [screenRunning, setScreenRunning] = useState(false);
  const [screenPlanning, setScreenPlanning] = useState<boolean | 'drawing'>(false);
  const screenApprovalRef = useRef<((approved: boolean) => void) | null>(null);
  const screenConsentRef = useRef(false);
  const screenGate = useMemo(() => createChatScreenEntry({
    acp: acpForAsk,
    sessionId,
    isDesktop: shell.desktop,
    consent: { granted: () => screenConsentRef.current, grant: () => { screenConsentRef.current = true; } },
    providers: { screen: 'this computer', voice: 'on-device speech recognition' },
    askStart: (prompt) => new Promise<boolean>((resolve) => {
      screenApprovalRef.current?.(false);
      screenApprovalRef.current = resolve;
      setScreenStartPrompt(prompt);
    }),
    confirm: async () => true, // Already asked: the start card names the exact steps, and the daemon can neither press nor send (chat-screen-asks-first.test.ts).
    onPlain: ({ planning, drawing, taken }) => {
      setScreenPlanning(planning && drawing ? 'drawing' : planning);
      if (taken) setMessages((prev) => [...prev, { id: `screen-ask-${Date.now()}`, role: 'user', text: taken, timestamp: Date.now() }]);
    },
    onEvent: (event) => {
      if (event.type === 'thinking') setScreenRunning(true);
      if (event.type === 'card' || event.type === 'declined') setScreenRunning(false);
      if (event.type === 'card' && event.card.stopped) {
        setScreenStartPrompt(null);
        const resolve = screenApprovalRef.current;
        screenApprovalRef.current = null;
        resolve?.(false);
      }
    },
    onCard: (card) => {
      setScreenRunning(false);
      setMessages((prev) => [...prev, { id: `screen-${card.ref.run}-${Date.now()}`, role: 'assistant', text: card.result, timestamp: Date.now(), blocks: [{ kind: 'output_card', card }] }]);
    },
    onMessage: (text) => {
      setScreenRunning(false);
      setMessages((prev) => [...prev, { id: `screen-msg-${Date.now()}`, role: 'assistant', text, timestamp: Date.now() }]);
    },
  }), [acpForAsk, sessionId, shell.desktop]);
  useEffect(() => {
    screenGate.leave(false); // a remount reuses the same gate
    return () => {
      screenGate.leave();
      const resolve = screenApprovalRef.current;
      screenApprovalRef.current = null;
      resolve?.(false);
      setScreenStartPrompt(null);
      setScreenPlanning(false);
    };
  }, [screenGate]);
  // «Shall I do it for you?» of the look card: the same door as a typed `:screen` line, with its own card and yes.
  useEffect(() => (acpForAsk && sessionId ? takeFromLook((line, request) => { void screenGate.submit({ text: line, via: 'text', request }); }) : undefined), [acpForAsk, screenGate, sessionId]);

  // M6 PR 2 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) —
  // debug-tap opt-in. Read once from URL at mount so users can flip
  // the drawer on by visiting `/chat?debug-tap=on`; subsequent state
  // is owned by `drawerOpen` (user can close the drawer without
  // navigating away). The boolean propagates through every
  // `runChatTurnStreaming` call so the daemon-side bridge activates
  // per-turn, mirroring matching debug.log events back as `debug.line`
  // envelopes. Guarded for SSR (window may be undefined).
  const debugTapInitiallyOn = useMemo<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('debug-tap') === 'on';
    } catch {
      return false;
    }
  }, []);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(debugTapInitiallyOn);

  // Flatten debug.line entries across every assistant message in
  // chronological turn order. The accumulator stores them in a
  // per-message `debug_session` block (one block per turn, ring-capped
  // at 200 lines); the drawer wants a single ordered list across the
  // entire conversation so the user sees turn N's daemon trace right
  // below turn N-1's. We rely on message insertion order — placeholders
  // are appended on `turn-begin` and finalized in-place. `seq` resets
  // per turn (each per-turn bridge has its own SeqTracker), so the
  // drawer uses (loggedAt, seq, idx) as the React key.
  const debugLines = useMemo<DebugTapLine[]>(() => {
    const out: DebugTapLine[] = [];
    for (const m of messages) {
      if (!Array.isArray(m.blocks)) continue;
      for (const b of m.blocks) {
        if (b.kind !== 'debug_session') continue;
        for (const line of b.lines) {
          out.push({
            seq: line.seq,
            category: line.category,
            event: line.event,
            ...(line.data !== undefined ? { data: line.data } : {}),
            loggedAt: line.loggedAt,
          });
        }
      }
    }
    return out;
  }, [messages]);

  // handleSubmitRef — `handleSubmit` is recreated each render; the queue drain reads the latest one through this ref.
  const handleSubmitRef = useRef<(text: string, queued?: boolean, literal?: boolean, personaId?: string, pages?: readonly LocalNote[], typedAt?: number | null, heldId?: string) => Promise<void>>(async () => {});

  // The team of this chat (TeamLine): the run whose stage is open, and the sentences that stop it while it works.
  const [shownTeam, setShownTeam] = useState<{ chat: string; organ: string } | null>(null);
  const stopSentences = useRef<readonly string[]>([]);
  const [teamStops, setTeamStops] = useState(false);

  // A turn that this page did not start: it was opened again, or the turn began elsewhere.
  const cancelTurn = useCallback((): void => {
    if (sessionId && acpRef.current) {
      void acpRef.current.send('session/cancel', { sessionId }).catch((error) => {
        debugLog('webterm.chat.stop.failed', { reason: String(error) });
        toast.error(wordsRef.current('Could not stop the answer. Try again.'));
      });
    }
  }, [sessionId]);
  const handleStop = useCallback((): void => {
    // The same door is used when a new message ends a wait on a web page: that message goes next, so nothing is held.
    if ((abortController?.signal.reason as Error | undefined)?.message !== 'new-message') {
      holdQueue();
      // Words that wait for their file: back in the box.
      const early = heldNow.current;
      if (early) { setHeld(null); keepPages(early.along.pages ?? []); setComposerPrefill((previous) => ({ text: early.text, id: (previous?.id ?? 0) + 1, restore: true })); }
    }
    if (abortController && streamTurn.current) {
      const turn = streamTurn.current;
      if (turn.stopping) abortController.abort(); // a second press: the screen ends now, the stop is on its way
      else if (!abortController.signal.aborted) { // ended already by a new message (stopBrowserWaitForMessage): its request closes by itself
        turn.stopping = true;
        void stopAnswer({
          began: turn.began,
          send: (id) => client.fetchJson('/v1/prompt/stream', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stop: true, sessionId: id, stopToken: turn.token }),
          }),
          endScreen: () => abortController.abort(),
          endRequest: () => turn.request.abort(),
          tell: () => { debugLog('webterm.chat.stop.failed', {}); toast.error(wordsRef.current('It has stopped here, but the answer may go on at the service.')); },
        });
      }
    } else if (abortController) abortController.abort();
    else if (observingTurn) cancelTurn();
    debugLog('webterm.chat.stop', { had: !!abortController, observingTurn });
  }, [abortController, observingTurn, cancelTurn, client]);

  // DESKTOP-SIMPLE-MODE — Stop on the chat's browser widget and on the desktop browser's toolbar stops this same turn.
  useEffect(() => {
    if ((!abortController && !observingTurn) || typeof window === 'undefined') return;
    const onStop = (): void => handleStop();
    window.addEventListener(CHAT_STOP_EVENT, onStop);
    return () => window.removeEventListener(CHAT_STOP_EVENT, onStop);
  }, [abortController, observingTurn, handleStop]);

  // Phase B-3 — global Esc binding. Only active while a turn is
  // running. Excludes Esc when typing in inputs/textareas so the
  // user can still clear typed text without aborting the turn (the
  // composer handles its own Esc semantics elsewhere).
  useEffect(() => {
    if (!abortController && !observingTurn) return;
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      const target = ev.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      // After a message is sent the cursor is still in the message box: while a team works, Esc in the empty box stops it.
      const emptyBox = teamStops && !ev.defaultPrevented && !ev.isComposing && target instanceof HTMLTextAreaElement
        && 'draftKept' in target.dataset && target.value === '';
      if (!emptyBox && (tag === 'input' || tag === 'textarea' || target?.isContentEditable)) {
        return;
      }
      ev.preventDefault();
      handleStop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [abortController, observingTurn, handleStop, teamStops]);


  const handleAttached = useCallback((entries: AttachmentMeta[]): void => {
    setPendingAttachments((prev) => [...prev, ...entries]);
    debugLog('webterm.chat.attach.queue', {
      added: entries.length,
      filenames: entries.map((e) => e.filename),
    });
  }, []);

  // BROWSER-ASK-ABOUT-SELECTION — the browser pane's selection arrives as one chip; a newer one replaces it.
  useEffect(() => {
    const receive = (event: Event): void => {
      const detail = (event as CustomEvent).detail;
      if (!browserSelectionNote(detail)) return;
      setPendingAttachments((prev) => applyBrowserSelection(detail, prev, localNoteText.current, (note) => note.meta) ?? prev);
      event.preventDefault();
    };
    window.addEventListener(BROWSER_SELECTION_EVENT, receive);
    return () => window.removeEventListener(BROWSER_SELECTION_EVENT, receive);
  }, []);

  const attachLocalFiles = async (files: readonly File[]): Promise<void> => {
    let used = 0;
    for (const text of localNoteText.current.values()) used += new Blob([text]).size;
    const { accepted, refused } = await ingestLocalNotes(files, used);
    for (const note of accepted) localNoteText.current.set(note.meta.id, note.text);
    if (accepted.length) {
      handleAttached(accepted.map((note) => note.meta));
      toast.success(`📎 ${words('{name} · secrets are hidden before it is sent', { name: accepted.length === 1 ? accepted[0]!.meta.filename : words('{count} files', { count: accepted.length }) })}`);
    }
    for (const r of refused) toast.error(`${r.filename}: ${words(r.reason)} (${words(LOCAL_NOTE_LIMIT_NOTICE)})`);
  };

  const uploads = useChatUploads((file, filename) => uploadAttachment({ file, filename, baseUrl: config.baseUrl, ...(config.token ? { token: config.token } : {}),
    signal: AbortSignal.timeout(UPLOAD_LIMIT_MS) }), (meta, file) => { if (!drawing.placed(meta, file)) handleAttached([meta]); });
  const drawing = useChatDrawing({ row: pendingAttachments, setRow: setPendingAttachments, start: uploads.start, config, session: sessionId, failed: () => toast.error(wordsRef.current('The picture could not be opened for drawing.')) });
  const uploadTransferFiles = async ({ files, tooLarge, tooMany }: ChatFileExtraction): Promise<void> => {
    if (tooLarge) toast.error(`${tooLarge} files exceed the 10 MiB attachment limit`);
    if (tooMany) toast.error(`${tooMany} files exceed the 10-file attachment limit`);
    if (files.length === 0) return;
    if (isBareWebChatOrigin()) { await attachLocalFiles(files.map((entry) => entry.file)); return; }
    if (!config.baseUrl) {
      toast.error(NEXUS_URL_MISSING);
      return;
    }
    uploads.start(files);
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    const extracted = extractClipboardFiles(event.clipboardData, Date.now());
    if (extracted.files.length === 0 && extracted.tooLarge === 0 && extracted.tooMany === 0) return;
    event.preventDefault();
    void uploadTransferFiles(extracted);
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    setDropOverlay((state) => nextDropOverlay(state, 'enter', hasDroppedFiles(event.dataTransfer)));
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    setDropOverlay((state) => nextDropOverlay(state, 'leave', hasDroppedFiles(event.dataTransfer)));
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (hasDroppedFiles(event.dataTransfer)) event.preventDefault();
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    setDropOverlay((state) => nextDropOverlay(state, 'drop', hasDroppedFiles(event.dataTransfer)));
    const extracted = extractDroppedFiles(event.dataTransfer);
    if (extracted.files.length === 0 && extracted.tooLarge === 0 && extracted.tooMany === 0) return;
    event.preventDefault();
    void uploadTransferFiles(extracted);
  };

  // Drain attachments handed off by a Share Target upload that outlived its
  // Chat mount. Listen as well as checking storage: the upload can finish just
  // after this effect ran during a route transition.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const consume = (): void => {
      try {
        const raw = window.sessionStorage.getItem(SHARE_ATTACHMENTS_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw) as AttachmentMeta[];
        if (!Array.isArray(parsed) || parsed.length === 0) return;
        setPendingAttachments((prev) => mergeAttachments(prev, parsed));
        // In the phone app the person just pressed for it, and the note would lie over the box.
        if (!document.documentElement?.hasAttribute?.('data-phone-app')) toast.success(wordsRef.current('{count} put into the message box', { count: parsed.length }));
        debugLog('pwa.chat.share-attachments.consume', { count: parsed.length });
      } catch (e) {
        debugLog('pwa.chat.share-attachments.parse-failed', {
          reason: e instanceof Error ? e.message : String(e),
        });
      }
    };
    window.addEventListener('elanous:pwa-share-attachments', consume);
    consume();
    return () => window.removeEventListener('elanous:pwa-share-attachments', consume);
  }, []);

  // P3(2026-07-12): 구 S3b 핸드오프 seed(sessionStorage 전사 복사) 제거 —
  // writer 0(stash 경로는 R5 전환 때 소거)에 R4 복원 seed 와 이중이었다.
  // 이어가기 = setSessionId + R4 시각 seed + 데몬 R5 read-through 단일 경로
  // (S4 "진짜 이어감 ≠ 복사" 계약).

  // 세션 복원(R4 · 2026-07-09) — 마운트/세션 전환 시 on-disk 저장소에서 대화를
  // 다시 불러와 seed. PWA 챗은 이제 ~/.elanous/sessions 로 write-through(R3) 되므로
  // 탭 이동 후 돌아와도 리셋되지 않는다. 진행 중 메시지는 덮지 않음.
  useEffect(() => {
    if (!sessionId) return;
    // WEBCHAT-SESSION-HISTORY-PERSIST — bare 핸들 호스트도 이제 /v1/sessions/store/:id 를
    // 회원 스코프로 넘긴다(자기 대화만 · 새 세션은 ifExists=1 → exists:false). 이전 대화를 열면 복원한다.
    let alive = true;
    void (async () => {
      try {
        const r = await client.fetchJson<{ ok?: boolean; place?: unknown; messages?: { role: string; content: string; botTurnOwner?: string }[] }>(
          `/v1/sessions/store/${encodeURIComponent(sessionId)}?ifExists=1`,
        );
        const byId = await namesFor(client, r?.messages ?? []);
        if (!alive) return;
        setReadTo(parsePlace(r?.place));
        const persisted = (r?.messages ?? []).map((message) => message.content).filter((content): content is string => typeof content === 'string');
        const pendingSideAnswers = restorePendingSideAnswers(sessionId, persisted);
        if ((!r?.messages || r.messages.length === 0) && pendingSideAnswers.length === 0) return;
        setMessages((prev) => {
          // ⛔⭐ 선별은 `session-restore.ts` 가 한다 — 여기 인라인으로 두면 시험이 못 문다.
          //   📏 2026-08-22: 이 자리가 `[tool_use]`/`[tool_result]` 를 «그대로» 그려서
          //     복원된 화면의 **69%(472 중 327줄)** 가 그 글자였다.
          // The store has no card job/message ids. Equal text cannot prove that
          // a stored reply belongs to this poll, so preserve the entire history.
          return putHistoryBefore(prev, restorableChatMessages(r?.messages ?? [], Date.now(), config, { byId, gone: words('A bot you removed') }), pendingSideAnswers);
        });
      } catch {
        // ifExists=1 returns an empty successful response for a new session.
        // A rejected request means restore failed; keep that distinct for the user.
        if (alive) toast.error(words('The conversation could not be read. Reload the page and try again.'));
      } finally {
        if (alive) setRestoredSession(sessionId);
      }
    })();
    return () => { alive = false; };
  }, [sessionId, client]);

  useTogetherCatchUp(sessionId, restoredSession, client, config, currentSessionRef, setMessages);

  // The initial history request may race session/load. After recovery, merge only
  // recovered rows so the existing live-turn and history behavior is unchanged.
  useEffect(() => {
    if (!sessionId || !acpForAsk || acpRound > 0) return; // a page that comes back reads the whole conversation once, below
    let alive = true;
    void (async () => {
      try {
        const loaded = await acpForAsk.ready;
        if (!alive || loaded !== sessionId) return;
        const result = await client.fetchJson<{ messages?: Array<{ role: string; content: string; botTurnOwner?: string }> }>(`/v1/sessions/store/${encodeURIComponent(sessionId)}?ifExists=1`);
        const now = Date.now();
        const stored = restorableChatMessages(result.messages ?? [], now, config, { byId: await namesFor(client, result.messages ?? []), gone: words('A bot you removed') }).map(message => ({ ...message, id: `late-${now}-${message.id}` }));
        const recovered = stored.filter(message => message.halfAnswer);
        // An answer, or why there is none, that was written after the first reading and before this page listened: only the question stands here.
        if (alive) setMessages(previous => previous.at(-1)?.role === 'user' && !localTurnInFlightRef.current ? catchUpMessages(previous, stored, null)
          : [...previous, ...recovered.filter(row => !previous.some(existing => existing.halfAnswer?.turnId === row.halfAnswer?.turnId))]);
      } catch { if (alive) toast.error('Could not read the half answer'); }
    })();
    return () => { alive = false; };
  }, [sessionId, client, acpForAsk, acpRound]);

  const handleRemoveAttachment = useCallback((id: string): void => {
    setPendingAttachments((prev) => prev.filter((e) => e.id !== id));
    localNoteText.current.delete(id);
    acknowledgeShareAttachmentIds([id]);
  }, []);

  const ctx: ChatRuntimeContext = {
    client,
    sessionId,
    provider: config.provider,
    setSessionId,
    daemon: { baseUrl: config.baseUrl, ...(config.token ? { token: config.token } : {}) },
    messages,
  };

  const append = (msg: ChatMessage): void => {
    setMessages((prev) => [...prev, msg]);
  };

  // SHARE-INTO-CHAT-AND-ROOM — what the person sends into the open chat from the share window stands here at once.
  useEffect(() => {
    const arrived = (event: Event): void => {
      const { sessionId: into, text } = (event as CustomEvent<SharedIntoChat>).detail;
      if (into === sessionId) setMessages((prev) => [...prev, newUserMessage(text)]);
    };
    window.addEventListener(SHARED_INTO_CHAT_EVENT, arrived);
    return () => window.removeEventListener(SHARED_INTO_CHAT_EVENT, arrived);
  }, [sessionId]);

  const pollCard = async (id: string, owner: string, progressId: string, controller: AbortController, startedAt?: number): Promise<'not-card' | 'done' | 'failed' | 'interrupted'> => {
    const result = await waitCardFollowup(client, id, {
      signal: controller.signal,
      ...(startedAt === undefined ? {} : { startedAt }),
      onStatus: (status) => debugLog('pwa.chat.card-followup', { phase: 'poll', status }),
    });
    if (controller.signal.aborted || currentSessionRef.current !== owner) return 'interrupted';
    const storage = cardFollowupStorage();
    if (storage) forgetCardFollowup(storage, owner, id);
    if (result.status === 'not-card') {
      setMessages((prev) => prev.filter((m) => m.id !== progressId));
      debugLog('pwa.chat.card-followup', { phase: 'fallback', status: result.status });
      return 'not-card';
    }
    if (result.status === 'done' && result.replies?.length === 3 && result.replies.every((reply) => typeof reply === 'string')) {
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== progressId),
        ...result.replies!.map((reply, index) => ({
          id: `${progressId}-${index}`, role: 'assistant' as const, text: reply,
          timestamp: Date.now(), meta: { provider: config.provider },
        })),
      ]);
      debugLog('pwa.chat.card-followup', { phase: 'complete', status: 'done' });
      return 'done';
    } else {
      setMessages((prev) => prev.map((m) => m.id === progressId
        ? { ...m, streaming: false, text: words('The business card could not be read. Send it again.') } : m));
      debugLog('pwa.chat.card-followup', { phase: 'complete', status: 'failed' });
      return 'failed';
    }
  };

  useEffect(() => {
    if (!sessionId) return;
    const storage = cardFollowupStorage();
    if (!storage) return;
    const controllers = readPendingCardFollowups(storage, sessionId).map(({ id, startedAt }) => {
      const controller = new AbortController();
      const progressId = `m-card-resume-${id}`;
      setMessages((prev) => prev.some((m) => m.id === progressId) ? prev : [...prev, {
        id: progressId, role: 'assistant', text: words('Reading the business card…'), streaming: true, timestamp: startedAt,
        meta: { provider: config.provider },
      }]);
      void pollCard(id, sessionId, progressId, controller, startedAt).catch(() => {
        if (controller.signal.aborted || currentSessionRef.current !== sessionId) return;
        setMessages((prev) => prev.map((m) => m.id === progressId
          ? { ...m, streaming: false, text: words('The business card could not be read. Send it again.') } : m));
      });
      return controller;
    });
    return () => { controllers.forEach((controller) => controller.abort()); };
  }, [client, sessionId]);

  const executeTurn = async (text: string, queued = false, literal = false, personaId?: string, pages: readonly LocalNote[] = [], typedAt: number | null = null, heldId?: string): Promise<void> => {
    setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-begin' }));
    debugLog('webterm.chat.input', {
      len: text.length,
      attachCount: pendingAttachments.length,
    });

    // P-3 §6.9 (2026-05-07) — multi-part user content path. When the
    // queue carries an image AND the active provider is vision-capable
    // (composer-side heuristic; daemon-side gate is authoritative), we
    // ship a `userContent` ContentBlock[] so the image bytes reach the
    // LLM intact. Non-image attachments and the legacy [attached]
    // <path> hint stay on the text path so existing fs-tool flows keep
    // working. When the model can't take vision input (Q3=B), the user
    // sees a toast + the queue is drained (skip) — they can switch to
    // a vision model and re-attach.
    const attached = queued ? [] : [...pendingAttachments, ...pages.map((page) => page.meta)];
    if (!queued) { setPendingAttachments([]); drawing.sent(); }
    // OWN-PHOTO-IS-SEEN, SENT-FILE-BY-ITS-NAME — pictures and files stand in the person's own message, as they do when the chat is
    // opened again. A picture that does not go along, and a note whose words are sent, are named below it.
    const shown = new Set<string>(); // the lines of this message in the talk
    const show = (line: ChatMessage): void => { shown.add(line.id); append(line); };
    const showSent = (withPictures: boolean): void => {
      const pictures = withPictures ? attached.filter(isImageAttachment) : [];
      const files = attached.filter((e) => e.path && !isImageAttachment(e) && !isLectureNoteAttachment(e));
      const blocks: ChatBlock[] = [...(text ? [{ kind: 'text' as const, text }] : []), ...pictures.map((e) => sentPicture(e.id, e.filename, config.baseUrl, config.token)), ...files.map((e) => ({ kind: 'file' as const, place: e.path! }))];
      if (blocks.length) show({ ...newUserMessage(text), ...(pictures.length || files.length ? { blocks } : {}) });
      const named = attached.filter((e) => !pictures.includes(e) && !files.includes(e));
      if (named.length) show(newMetaMessage(`📎 attached: ${named.map((e) => e.filename).join(', ')}`));
    };
    const card = !queued && !attached.some((e) => isDrawn(e.filename)) ? isCardRequest(text, attached) : { ok: false } as const;
    let cardWasDisplayed = false;
    if (card.ok) {
      let owner = currentSessionRef.current;
      if (!owner) {
        owner = generateSessionId();
        adoptedSessionRef.current = owner;
        currentSessionRef.current = owner;
        props.onSessionAdopt?.(owner);
        setSessionId(owner);
      }
      const cardController = new AbortController();
      cardFollowupControllerRef.current = cardController;
      cardFollowupOwnerRef.current = owner;
      cardWasDisplayed = true;
      showSent(true); // a photo without words may be a business card, and is looked at as one first
      const progressId = `m-card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      append({ id: progressId, role: 'assistant', text: words('Reading the business card…'), streaming: true, timestamp: Date.now(), meta: { provider: config.provider } });
      setPending(true);
      debugLog('pwa.chat.card-followup', { phase: 'start', status: 'judging' });
      try {
        const id = await startCardFollowup(client, card.attachmentId, card.context, cardController.signal);
        if (cardController.signal.aborted || currentSessionRef.current !== owner) return;
        const storage = cardFollowupStorage();
        const startedAt = Date.now();
        if (storage) rememberCardFollowup(storage, { sessionId: owner, id, startedAt });
        const outcome = await pollCard(id, owner, progressId, cardController, startedAt);
        if (outcome === 'done') acknowledgeSubmittedShareAttachments(attached);
        else if (outcome === 'failed') setPendingAttachments((prev) => restoreStagedShareAttachments(prev, attached));
        if (outcome !== 'not-card' || cardController.signal.aborted || currentSessionRef.current !== owner) return;
      } catch {
        if (cardController.signal.aborted || currentSessionRef.current !== owner) return;
        setPendingAttachments((prev) => restoreStagedShareAttachments(prev, attached));
        setMessages((prev) => prev.map((m) => m.id === progressId
          ? { ...m, streaming: false, text: words('The business card could not be read. Send it again.') } : m));
        debugLog('pwa.chat.card-followup', { phase: 'complete', status: 'failed' });
        return;
      } finally {
        if (cardFollowupControllerRef.current === cardController) cardFollowupControllerRef.current = null;
        if (!cardController.signal.aborted && currentSessionRef.current === owner) {
          setPending(false);
          setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-end' }));
        }
      }
    }
    const imageAttachments = attached.filter(isImageAttachment);
    const nonImageAttachments = attached.filter((e) => !isImageAttachment(e));
    const visionCapable = isProviderUserMessageVisionCapable(config.provider);
    const willShipImages = imageAttachments.length > 0 && visionCapable;
    if (imageAttachments.length > 0 && !visionCapable) {
      // Q3=B — UI toast for the non-vision case. Image bytes are
      // dropped from this turn (kept implicit by not building the
      // userContent block). User can switch model + re-attach for
      // the next turn.
      toast.warning(
        words('This model cannot see pictures, so {count} were left out. Choose a model that can and attach them again.', { count: imageAttachments.length }),
      );
    }
    const localNotes = nonImageAttachments.filter((e) => isLocalNoteId(e.id) && localNoteText.current.has(e.id));
    const notes = nonImageAttachments.filter((e) => !isLocalNoteId(e.id) && isLectureNoteAttachment(e));
    if (nonImageAttachments.some((e) => isLocalNoteId(e.id) && !localNoteText.current.has(e.id))) {
      // Fail closed: never send a turn that silently lacks an attached note.
      setPendingAttachments((prev) => mergeAttachments(prev, attached));
      setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1 }));
      setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-end' }));
      toast.error(words('The text of an attached note was lost. Remove the note and attach it again.'));
      return;
    }
    let extractedNotes: string[] = [];
    if (notes.length > 0) {
      try {
        if (!config.baseUrl) throw new Error('missing daemon');
        extractedNotes = await Promise.all(notes.map(async (note) => {
          const result = await fetchLectureNote(note, { baseUrl: config.baseUrl, token: config.token });
          if (result.truncated) toast.warning(words('{name}: only the first 20 KB are sent.', { name: note.filename }));
          return noteToText(note.filename, result.text);
        }));
      } catch {
        setPendingAttachments((prev) => mergeAttachments(prev, attached));
        setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1 }));
        setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-end' }));
        toast.error(words('The notes could not be read. Check the file and send again.'));
        return;
      }
    }
    extractedNotes = [...localNotes.map((n) => formatLocalNote(n.filename, localNoteText.current.get(n.id)!)), ...extractedNotes];
    const attachLines = nonImageAttachments.filter((e) => !isLectureNoteAttachment(e))
      .map((e) => (e.path ? `[attached] ${e.path}` : ''))
      .filter((line) => line.length > 0);
    const composedText = composeTurnText({ notes: extractedNotes, attachLines, text });
    // Build the multi-part block list when we have images to ship.
    // Q1=B order: text first, then images. Each image fetch is the
    // composer's responsibility — bytes flow through the daemon
    // /v1/attachments endpoint so daemon and LLM see the same payload.
    let userContentBlocks: Awaited<
      ReturnType<typeof buildPromptUserContentFromAttachments>
    > = null;
    if (willShipImages && config.baseUrl) {
      try {
        userContentBlocks = await buildPromptUserContentFromAttachments(
          composedText,
          imageAttachments,
          { baseUrl: config.baseUrl, token: config.token },
        );
      } catch (err) {
        // Fall back to text-only path on conversion failure — the
        // user still gets a turn instead of a hard error.
        const msg = err instanceof Error ? err.message : String(err);
        debugLog('webterm.chat.attach.contentblock.error', { msg });
        toast.error(words('The picture could not be sent, only the text was: {why}', { why: msg }));
        userContentBlocks = null;
      }
    }

    // Display message: keep the user-typed text in the chat history
    // and surface attachment chips as a meta line so the user can see
    // exactly what was sent without polluting their own message body.
    if (!cardWasDisplayed) {
      showSent(willShipImages);
    }

    // Meta commands: only dispatch on the user-typed text (attachments
    // don't change meta semantics — `:help` with files attached still
    // means show help).
    const meta = !literal && text ? await dispatchMeta(text, ctx) : null;
    if (meta) {
      if (meta.text === '__CLEAR__') {
        setMessages([]);
      } else {
        const message = newMetaMessage(meta.text);
        if (meta.harnessAsk) message.blocks = [{ kind: 'harness_ask', acceptanceId: meta.harnessAsk.acceptanceId }];
        append(message);
      }
      if (meta.newSessionId) {
        sessionGenerationRef.current++;
        queueRef.current = clearChatQueue(); // not «updateQueue»: what the old conversation holds stays with it
        setQueue([]);
        queueSessionRef.current = meta.newSessionId;
        currentSessionRef.current = meta.newSessionId;
        setSessionId(meta.newSessionId);
      }
      return;
    }

    if (!config.baseUrl) {
      append(newMetaMessage('error: daemon baseUrl not configured. Visit /settings.'));
      standsAgain();
      return;
    }

    const undone = !literal && attached.length === 0 ? undoWeaveEdit(messages, text) : null;
    if (undone) {
      append({ id: `weave-undo-${Date.now()}`, role: 'assistant', text: 'Undone. This is the draft before that change.', blocks: [undone], timestamp: Date.now() });
      return;
    }
    const namedEdit = !literal && attached.length === 0 ? namedWeaveEdit(messages, text) : null;
    if (namedEdit) {
      setPending(true);
      try {
        const result = await client.fetchJson<unknown>('/v1/graphs/author/chat', { method: 'POST', body: JSON.stringify(namedEdit) });
        const blocks: ChatBlock[] = [];
        pushWeaveDraftBlock(blocks, 'author_weave', result);
        append({ id: `weave-edit-${Date.now()}`, role: 'assistant', text: blocks.length ? '' : 'No draft came back.', blocks: blocks.map(block => block.kind === 'weave_draft' ? { ...block, edited: true as const } : block), timestamp: Date.now() });
      } catch (error) {
        append(newMetaMessage(`Could not edit the card: ${error instanceof Error ? error.message : String(error)}`));
      } finally {
        setPending(false);
        setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-end' }));
      }
      return;
    }

    setPending(true);
    // DESKTOP-SIMPLE-MODE · Running — this conversation shows in the chat list's «Running» section until the turn ends.
    const runningAs = currentSessionRef.current;
    const runningGeneration = sessionGenerationRef.current;
    markChatRunning(runningAs);
    // SPOKEN-SHORT-ANSWERS — who spoke is answered aloud; who types is not.
    const spoken = takeSpoken(text);
    chatWasSpokenTo(sessionId, spoken);
    const askedAt = Date.now();
    // Phase B-4 follow-up — flag the local turn so the observer
    // mounted on this same sessionId (multi-tab fanout) drops the
    // duplicate event stream. Cleared in the finally block below.
    localTurnInFlightRef.current = true;
    // Phase B-1 (PWA chat streaming · 2026-05-06) — insert a
    // placeholder assistant message and grow its text from each
    // SSE `text-delta`. id stays stable so React preserves the bubble
    // across renders; we replace it with the finalized message on
    // success so meta (stopReason / provider) lands.
    const placeholderId = `m-stream-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const placeholder: ChatMessage = {
      id: placeholderId,
      role: 'assistant',
      text: '',
      streaming: true,
      timestamp: Date.now(),
      meta: { provider: config.provider },
    };
    append(placeholder);
    // Phase B-3 — own AbortController for this turn so Stop / Esc
    // can fire abort mid-stream. Daemon SSE handler `cancel` aborts
    // the per-turn LLM controller server-side once the fetch closes.
    const ac = new AbortController();
    localTurnControllerRef.current = ac;
    setAbortController(ac);
    // CV-1b (PLAN v1.2 §5 · 2026-05-07) — chat self-turn path selection.
    //   • ACP path (preferred · runChatTurnAcp): chat 의 자기 turn 이 ACP
    //     `session/prompt` RPC + chunks listener. webterm dock 과 같은
    //     architecture, daemon-side 의 단일 broadcast pipeline 활용.
    //   • SSE fallback (legacy · runChatTurnStreaming): sessionId 미발급
    //     상태 (첫 turn 전 handshake 미완) 또는 ACP useEffect 가 mount
    //     실패 (config.baseUrl 변경 race) 시 안전망. Q4=D1 결정 — CV-2
    //     에서 SSE handler 자체 제거 시 fallback 도 함께 제거.
    const acpInst = acpRef.current;
    const useAcpPath = Boolean(acpInst && sessionId && config.baseUrl && !noLiveLine());
    let resolveStream!: (began: Began) => void;
    const stream = useAcpPath ? null : {
      began: new Promise<Began>((resolve) => { resolveStream = resolve; }),
      resolve: (began: Began) => resolveStream(began),
      token: crypto.randomUUID(),
      stopping: false,
      request: new AbortController(),
    };
    // «Stop» ends the screen and the request each in its own time (stopAnswer). Anything else that ends this turn ends both.
    if (stream) ac.signal.addEventListener('abort', () => queueMicrotask(() => { if (!stream.stopping) stream.request.abort(); }), { once: true });
    streamTurn.current = stream;
    // Keep the turn's own lease across the session-adoption effect cleanup.
    // The handshake may replace a stale stored id before session/prompt starts.
    let turnAcp: AcpConnection | null = null;
    let offTurnUsage: (() => void) | undefined;
    // CHAT-RECONNECTS-ITSELF — the page may still wait for its next try. A message sent now opens a connection for its own
    // answer, and approval cards come through that one: the page takes the same connection at once.
    if (useAcpPath && acpInst && isLost(acpInst)) setAcpRound((n) => n + 1);
    debugLog('webterm.chat.runturn.path', { useAcpPath, hasAcp: !!acpInst, hasSession: !!sessionId });
    const sendId = onTheWay.current?.entry.sendId;
    const messageId = sendId ?? randomId();
    let answering = false;
    let asked = false; // false: the message cannot have reached the service
    /** The service has taken it, or a part of its answer is here. While it still waits for another window it has not gone out. */
    const way = onTheWay.current;
    const answerBegan = (): void => { if (!answering) { answering = true; wentOut(); } };
    /** It waits behind another window. What came until now was the answer of that window: the tab keeps the message. */
    const notYet = (): void => {
      if (answering && way && !onTheWay.current) { onTheWay.current = way; if (way.session === currentSessionRef.current) updateQueue(queueRef.current); }
      answering = false;
    };
    const onPartial = (full: string, segmentStart?: number): void => {
      if (stream && ac.signal.aborted) return; // the screen has stopped
      if (full) answerBegan();
      setMessages((prev) =>
        prev.map((m) => (m.id === placeholderId
          ? { ...m, text: full, ...interimFindings(m, segmentStart), ...(segmentStart !== undefined ? { finalTextStart: segmentStart } : {}) }
          : m)),
      );
    };
    const onPartialBlocks = (blocks: ChatBlock[]): void => {
      if (stream && ac.signal.aborted) return;
      if (blocks.length) answerBegan();
      // Phase B-2/B-3 — mid-stream blocks (image · tool_use pill) attach
      // to the placeholder so users see them live. Final message replaces
      // the placeholder anyway, but this keeps the bubble live while the
      // agent finishes thinking.
      setMessages((prev) =>
        prev.map((m) => (m.id === placeholderId ? { ...m, blocks } : m)),
      );
    };
    try {
      if (useAcpPath) {
        turnAcp = client.connectAcp({ sessionId });
        // Its own function: this turn and the chat share one connection, which keeps each function once — ending the turn would end the chat's report too.
        offTurnUsage = turnAcp.on('sessionUpdate', (frame) => receiveContextUsage(frame));
      }
      const lineSession = turnAcp ? await turnAcp.ready : undefined;
      asked = true;
      const { message, newSessionId, held: heldBack } = useAcpPath
        ? await runChatTurnAcp(turnAcp!, composedText, {
            ...ctx,
            ...(personaId ? { personaId } : {}),
            sessionId: lineSession || sessionId,
          }, {
            signal: ac.signal,
            typedText: text,
            ...(typedAt !== null ? { typedAt } : {}),
            ...(heldId ? { heldId } : {}),
            ...(sendId ? { messageId: sendId } : {}),
            ...(spoken ? { spoken: true } : {}),
            reconnect: async (receive) => {
              const mark = (lineLost: boolean) => setMessages((prev) => prev.map((m) => (m.id === placeholderId ? { ...m, lineLost } : m)));
              cutTurn.current = { sessionId, receive };
              try {
                return await lineBack({
                  open: () => { const line = client.connectAcp({ sessionId }); line.on('sessionUpdate', receive); return line; },
                  sessionId, signal: ac.signal, onStillLost: () => mark(true),
                  left: () => pageGone.current || currentSessionRef.current !== sessionId,
                });
              } finally { mark(false); }
            },
            ...(userContentBlocks ? { userContent: userContentBlocks } : {}),
            ...(drawerOpen ? { debugTap: true } : {}),
            conductor: conductorTurnMeta(),
            onPartial,
            onPartialBlocks,
            // While this message waits, the answer of the other window is shown as that window's answer.
            onWaiting: (waiting) => { localTurnInFlightRef.current = !waiting; if (waiting) notYet(); },
          })
        : await untilStopped(runChatTurnStreaming(composedText, personaId ? { ...ctx, personaId } : ctx, {
            signal: stream!.request.signal,
            ...(userContentBlocks ? { userContent: userContentBlocks } : {}),
            ...(drawerOpen ? { debugTap: true } : {}),
            messageId,
            stopToken: stream!.token,
            onAccepted: (id) => {
              // After a stop the person may have gone on: the chat of this message is taken only while the page still stands where it was sent.
              const here = !ac.signal.aborted || (sessionGenerationRef.current === runningGeneration && (localTurnControllerRef.current ?? ac) === ac);
              if (!sessionId && currentSessionRef.current === sessionId && here) {
                adoptedSessionRef.current = id;
                currentSessionRef.current = id;
                props.onSessionAdopt?.(id);
                takeGoalAlong(sessionId, id);
                chatWasSpokenTo(id, spoken);
                setSessionId(id);
              }
              stream!.resolve({ id });
              if (!ac.signal.aborted) answerBegan();
            },
            onPartial,
            onPartialBlocks,
            onError: (info) => {
              stream!.resolve('ended'); // the service itself said so: no answer goes on
              if (!ac.signal.aborted) setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'error', payload: info }));
            },
          }).then((got) => { stream!.resolve('ended'); if (!ac.signal.aborted) answeredHere.current.add(messageId); return got; }, (error) => { stream!.resolve('data' in Object(error) ? 'ended' : 'lost'); throw error; }), ac.signal, () => stream!.stopping);
      if (heldBack === 'unsure' && answering) throw new Error('chat line lost');
      if (heldBack === 'page' || heldBack === 'unsure') {
        if (heldBack === 'unsure') toast.error(words(UNSURE_SENT));
        // Stop was pressed while it waited at the service, and the service could not write its list: this page holds the message.
        setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-end' }));
        setMessages((prev) => prev.filter((m) => m.id !== placeholderId && !shown.has(m.id)));
        if (onTheWay.current) standsAgain(true);
        else if (attached.length) {
          setPendingAttachments((prev) => restoreStagedShareAttachments(prev, attached));
          setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1, restore: true }));
        } else updateQueue([{ id: ++nextQueueId.current, text, held: true, ...(literal ? { literal } : {}), ...(typedAt !== null ? { typedAt } : {}) }, ...queueRef.current]);
        return;
      }
      acknowledgeSubmittedShareAttachments(attached);
      for (const e of attached) localNoteText.current.delete(e.id);
      setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-end' }));
      // Stop was pressed in another window: what waits here behind this answer does not go by itself either.
      if (message.meta?.stopReason === 'cancelled' && !ac.signal.aborted && heldBack !== 'gone') holdQueue();
      if (heldBack) {
        // It did not go. It stands in the held list, so the talk does not show it as sent. (Or it had gone before: it is in the talk of that time.)
        if (sendId && heldBack === 'gone') toast.info(words('This message had already been sent. It was not sent again.'));
        setMessages((prev) => prev.filter((m) => m.id !== placeholderId && !shown.has(m.id)));
        return;
      }
      // Replace the placeholder bubble with the finalized message so
      // meta (stopReason) attaches without a flicker.
      setMessages((prev) =>
        prev.map((m) => (m.id === placeholderId ? message : m)),
      );
      if (spoken && currentSessionRef.current === sessionId) {
        void answerSpoken(newSessionId ?? sessionId, message, askedAt);
      }
      if (newSessionId && newSessionId !== sessionId && currentSessionRef.current === sessionId) {
        adoptedSessionRef.current = newSessionId;
        if (activeTurns.current.delete(sessionId)) activeTurns.current.add(newSessionId);
        currentSessionRef.current = newSessionId;
        takeGoalAlong(sessionId, newSessionId);
        chatWasSpokenTo(newSessionId, spoken);
        setSessionId(newSessionId);
      }
    } catch (err) {
      setPendingAttachments((prev) => restoreStagedShareAttachments(prev, attached));
      const aborted = ac.signal.aborted;
      const msg = err instanceof Error ? err.message : String(err);
      // A held message of this page, and no sign that it went out: it stands in the list again, not in the talk and not in the box.
      // (Stop ends a request without a chat line in this same way, but that one has gone.)
      if (onTheWay.current && !failureKindOf(err) && (!aborted || useAcpPath)) {
        standsAgain('data' in Object(err));
        setMessages((prev) => prev.filter((m) => m.id !== placeholderId && !shown.has(m.id)));
        if (!aborted) toast.error(words(asked && !('data' in Object(err)) ? UNSURE_SENT : 'It was not sent. It is in the list again.'));
        debugLog('webterm.chat.held.not-sent', { reason: msg });
      } else if (aborted) {
        // User-driven cancel — preserve whatever streamed so far +
        // tag the bubble with a stopReason so the meta line shows
        // "aborted" instead of "end_turn". No toast, no error line.
        setMessages((prev) =>
          prev.map((m) =>
            m.id === placeholderId
              ? { ...m, blocks: stopTogetherCards(m.blocks), streaming: false, incomplete: true, meta: { ...m.meta, stopReason: 'aborted' } }
              : m,
          ),
        );
        debugLog('webterm.chat.runturn.stream.abort', { reason: msg });
      } else {
        const failure = failureKindOf(err);
        const cut = !failure && asked && !('data' in Object(err)) && !!turnAcp && isLost(turnAcp);
        if (turnAcp && isLost(turnAcp) && lostRef.current.sessionId === sessionId) lostRef.current.cutOff = placeholderId;
        // Preserve the partial answer for inspection without presenting it as final.
        setMessages((prev) => prev.map((m) => m.id === placeholderId
          ? { ...m, streaming: false, incomplete: true, meta: { ...m.meta, stopReason: msg, ...(failure ? { failure } : cut ? { failure: LINE_LOST } : {}) } } : m));
        // Only the connection was lost. A held message that was taken runs on, and is not laid ready to be sent once more; one that the
        // service held is laid in the box, for it may be the only copy.
        const runsOn = cut && answering;
        if (currentSessionRef.current === sessionId && text && !runsOn) {
          setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1, restore: true }));
        }
        toast.error(runsOn ? words('This message was sent, but the connection was lost before the answer ended. Open the chat again to see it.')
          : cut ? words('The connection was lost, and it is not certain that this message was sent. Look in the chat before you send it again.')
          : failure ? answerFailureWords(failure, korean) : `${answerFailureWords(failure, korean)} (${msg})`);
        // ⛔⭐⭐⭐ **사용자가 보는 실패를 «관측에도» 남긴다.**
        //   📏 2026-08-22 실측(19차 `[F]` 라이브): 화면엔 `error: socket closed: 1006` 이 떴는데
        //   ***`elanous logs` 에는 이 갈래의 흔적이 «하나도» 없었다*** — 바로 위 중단 갈래는 내는데
        //   ***「진짜 실패」만 조용했다.*** 🔑 사람은 겪고 있는데 관측은 「아무 일 없다」고 말한다.
        //   ⭐ 접미사 `error` 가 서버 severity 를 error 로 올린다(`deriveForwardLevel`).
        debugLog('webterm.chat.runturn.error', { reason: msg, useAcpPath });
        if (spoken && currentSessionRef.current === sessionId) void answerSpoken(sessionId, null, askedAt);
      }
    } finally {
      if (streamTurn.current === stream) streamTurn.current = null;
      offTurnUsage?.();
      turnAcp?.close();
      markChatDone(runningAs);
      if (sessionGenerationRef.current === runningGeneration || currentSessionRef.current === runningAs) {
        setPending(false);
      }
      if (localTurnControllerRef.current === ac) {
        localTurnControllerRef.current = null;
        setAbortController((controller) => controller === ac ? null : controller);
        localTurnInFlightRef.current = false;
      }
      if (cutTurn.current?.sessionId === sessionId) cutTurn.current = null;
      if (catchUp.current?.waits) { catchUp.current.waits = false; catchUp.current.run(); }
    }
  };
  /** Pages read for a message that goes back to the box stay with it, as its attachments. */
  const keepPages = (pages: readonly LocalNote[]): void => { if (pages.length) setPendingAttachments((prev) => mergeAttachments(prev, pages.map((page) => page.meta))); };
  /** `typedAt`: when the person sent it. A line from the queue brings its own; the page's own lines (`queued` without it) have
   *  none. `null`: nobody wrote down when, and it is not taken for «now». */
  const handleSubmit = async (text: string, queued = false, literal = false, personaId?: string, pages: readonly LocalNote[] = [], typedAt: number | null = queued ? null : Date.now(), heldId?: string): Promise<void> => {
    for (const page of pages) localNoteText.current.set(page.meta.id, page.text);
    const withFiles = pendingAttachments.length + pages.length > 0;
    const inAppMeta = !queued && !literal && !withFiles && isInAppMetaCommand(text);
    if (!queued && daemonAvailable === false && !turnActiveRef.current && !inAppMeta) {
      if (withFiles || (!literal && isMetaCommand(text))) {
        keepPages(pages);
        setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1, restore: true }));
        toast.error(words('The service is not connected. Please try again when it is ready.'));
        return;
      }
      const result = enqueueChat(queueRef.current, { id: ++nextQueueId.current, text, ...(literal ? { literal: true } : {}), ...(typedAt !== null ? { typedAt } : {}) });
      if (result.error) {
        setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1, restore: true }));
        toast.error(words('The waiting queue is full.'));
      } else if (result.queue.length) {
        updateQueue(result.queue);
        setWaitingForConnection(true);
      }
      return;
    }
    // «멈춰» while a team works is the stop button, not a message that waits for the team to end.
    if (turnActiveRef.current && !queued && !withFiles && stopSentences.current.includes(bareSentence(text))) { handleStop(); return; }
    if (turnActiveRef.current || (!queued && !(inAppMeta && daemonAvailable === false) && nextChats(queueRef.current).length > 0)) {
      if (!queued && (withFiles || (!literal && /^[\s]*[:/]/.test(text)))) {
        keepPages(pages);
        toast.info(words('Send this after the answer has ended.'));
        setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1 }));
        return;
      }
      const result = enqueueChat(queueRef.current, { id: ++nextQueueId.current, text, ...(literal ? { literal: true } : {}), ...(typedAt !== null ? { typedAt } : {}) });
      if (result.error) {
        toast.info(result.error);
        setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1 }));
      } else {
        updateQueue(result.queue);
        if (daemonAvailable === false) setWaitingForConnection(true);
        // Only a message that was taken ends the wait; one sent back to the box leaves it running.
        if (!queued && turnActiveRef.current) stopBrowserWaitForMessage(abortController);
      }
      return;
    }
    turnActiveRef.current = true;
    const turnGeneration = sessionGenerationRef.current;
    const turnSessionId = currentSessionRef.current;
    try {
      await executeTurn(text, queued, literal, personaId, pages, typedAt, heldId);
      wentOut();
    } finally {
      standsAgain();
      activeTurns.current.delete(turnSessionId);
      if (turnGeneration === sessionGenerationRef.current) activeTurns.current.delete(currentSessionRef.current);
      if (turnGeneration !== sessionGenerationRef.current) {
        debugLog('webterm.chat.queue.session-changed', { turnSessionId, currentSessionId: currentSessionRef.current });
      }
      if (turnGeneration === sessionGenerationRef.current || currentSessionRef.current === turnSessionId) {
        setTurnCompleted({ generation: sessionGenerationRef.current, sessionId: currentSessionRef.current });
      }
    }
  };

  // A waiting message has not been sent. Never retry a request whose delivery is uncertain.
  useEffect(() => {
    if (!waitingForConnection) return;
    const timer = setTimeout(() => {
      const text = nextChats(queueRef.current).map((entry) => entry.text).join('\n');
      updateQueue(queueRef.current.filter((entry) => entry.held));
      setWaitingForConnection(false);
      if (text) {
        setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1, restore: true }));
        toast.error(words('The service did not connect. Your message was returned to the input.'));
      }
    }, 180_000);
    return () => clearTimeout(timer);
  }, [waitingForConnection]);

  useEffect(() => {
    if (!waitingForConnection || daemonAvailable !== true || !sessionId || !config.baseUrl || turnActiveRef.current) return;
    const { entry, queue: remaining } = dequeueChat(queueRef.current);
    setOut(entry, remaining);
    setWaitingForConnection(false);
    if (entry) void handleSubmitRef.current(entry.text, true, false, undefined, [], entry.typedAt);
  }, [waitingForConnection, daemonAvailable, sessionId, config.baseUrl, turnCompleted]);

  // One completion starts at most one next turn; the lock also covers the render gap before pending updates.
  useEffect(() => {
    if (daemonAvailable === false || turnActiveRef.current || nextChats(queueRef.current).length === 0 ||
        !turnCompleted || turnCompleted.generation !== sessionGenerationRef.current ||
        turnCompleted.sessionId !== sessionId) return;
    const { entry, queue: remaining } = dequeueChat(queueRef.current);
    if (!entry) return;
    setOut(entry, remaining);
    void handleSubmitRef.current(entry.text, true, entry.literal, undefined, [], entry.typedAt, entry.heldId);
  }, [turnCompleted]);

  /** «Send» on a held message: exactly that one, and it counts as written now. While an answer is written it goes next. */
  const sendHeld = (one: ChatQueueEntry | { text: string; literal: true; heldId: string }): void => {
    if (daemonAvailable === false) { toast.error(words('The service is not connected. Please try again when it is ready.')); return; }
    const next = nextChats(queueRef.current), typedAt = Date.now();
    if (next.length >= CHAT_QUEUE_LIMIT) { toast.info(words('The waiting queue is full.')); return; }
    const mine = 'id' in one ? one : undefined, rest = mine ? removeChat(queueRef.current, mine.id) : queueRef.current;
    const entry: ChatQueueEntry = { id: ++nextQueueId.current, text: one.text, typedAt, ...(one.literal ? { literal: true } : {}), ...(mine ? { was: { ...mine, sendId: mine.sendId ?? randomId() } } : { heldId: one.heldId }) };
    if (turnActiveRef.current || next.length) updateQueue([...rest, entry]);
    else { setOut(entry, rest); void handleSubmitRef.current(one.text, true, one.literal, undefined, [], typedAt, one.heldId); }
  };
  const dropHeld = (ids: readonly string[]): void => {
    const line = acpRef.current, session = currentSessionRef.current;
    if (!line || !session || !ids.length) return;
    void removeHeldChats(line, session, ids).then((rows) => { if (rows && currentSessionRef.current === session) setServiceHeld({ session, rows }); })
      .catch(() => toast.error(words('Could not remove it. Try again.')));
  };
  // One list: what goes by itself, then what the person decides on, in the order in which it was written.
  const heldList = [...visibleQueue.filter((entry) => entry.held).map((entry) => ({ key: `here-${entry.id}`, text: entry.text, at: entry.typedAt ?? 0,
    onSend: () => sendHeld(entry), onRemove: () => updateQueue(removeChat(queueRef.current, entry.id)) })),
  ...heldRows.map((row) => ({ key: row.id, text: row.text || '📎', at: row.at, onSend: () => sendHeld({ text: row.text, literal: true, heldId: row.id }), onRemove: () => dropHeld([row.id]) }))]
    .sort((a, b) => a.at - b.at);

  // Keep the latest handleSubmit for the queue drain.
  // Runs every render to track the closure of pending / messages /
  // pendingAttachments etc.
  handleSubmitRef.current = handleSubmit;

  // Home already submitted. Wait for the destination conversation and its history before starting the turn.
  useEffect(() => {
    if (!config.baseUrl || !sessionId || restoredSession !== sessionId) return;
    const id = new URLSearchParams(window.location.search).get(HOME_CHAT_SUBMIT_PARAM);
    if (!id) return;
    const projectId = chatProjectId();
    if (projectId && projectSessionId(projectId) !== sessionId) return;
    const sentAt = homeChatSentAt(id);
    const text = takeHomeChatSubmit(id, projectId ?? null);
    if (text) void handleSubmitRef.current(text, false, false, undefined, [], sentAt ?? null);
  }, [config.baseUrl, restoredSession, sessionId]);

  // COPILOT-ABSORB ① (대표 12-06 18:1x · 18:2x) — the first line of an empty desktop conversation may be a goal: the conductor drafts
  // its checks (one card · ⏎ accepts). The conversation's project is the folder (no question); without one, one project pick.
  // A line the brain cannot check — and a line handed over from the first screen («Just chat instead») — is a chat line as before.
  const [goalDraft, setGoalDraft] = useState<WaitingGoalDraft | null>(null);
  const [goalBusy, setGoalBusy] = useState(false);
  const [goalError, setGoalError] = useState('');
  // CHAT-FIRST-LINE-SHOWS-AT-ONCE — while the conductor looks at the first line, the page already shows it, with «Thinking…» and Stop
  const [goalDrafting, setGoalDrafting] = useState<{ shown: ChatMessage[]; stop: AbortController } | null>(null);
  const goalDraftingRef = useRef(goalDrafting);
  goalDraftingRef.current = goalDrafting;
  const leftBehindSessions = useRef(new Set<string>());
  const lastGoalSession = useRef(sessionId);
  // the conversation that already started a goal: its next lines are the chat (talking to the running work), never a new draft
  const goalStartedIn = useRef<string | null>(null);
  // GOAL-RUN-SAYS — the goal this conversation started (kept on the device): its card says how it goes
  const [goalRun, setGoalRun] = useState<{ sessionId: string; started: StartedGoal } | null>(null);
  /** The conversation this page opened with (not one the person began on it). */
  const arrivedIn = useRef(sessionId);
  if (!arrivedIn.current) arrivedIn.current = sessionId;
  useEffect(() => {
    let started: StartedGoal | null = null;
    try { started = goalRunOf(window.localStorage, sessionId); } catch { started = null; }
    setGoalRun(started && sessionId ? { sessionId, started } : null);
  }, [sessionId]);
  // ⊕ remembered on the device, so a reload does not turn the chat's next line into a second goal
  const goalStartedStored = (id: string | null | undefined): boolean => { try { return goalStartedOnDevice(window.localStorage, id); } catch { return false; } };
  // the same conversation under the id the service gave it: its started goal (and «no second goal») goes with it
  const takeGoalAlong = (from: string | null | undefined, to: string): void => {
    if (goalStartedIn.current && goalStartedIn.current === from) goalStartedIn.current = to;
    if (arrivedIn.current === from) arrivedIn.current = to;
    try { moveGoal(window.localStorage, from, to); } catch { /* no storage: this page still holds the ref */ }
  };
  // A completed card is restored only in the conversation that owns it.
  // The look at the first line is ended here and not in a state update: ChatPanel builds this page anew for the next conversation.
  const lookingAt = useRef<AbortController | null>(null);
  useEffect(() => {
    const refresh = () => setGoalDraft(sessionId ? goalCards.get(sessionId) ?? null : null);
    refresh();
    const previousSession = lastGoalSession.current;
    if (previousSession && previousSession !== sessionId) {
      const text = goalDraftingRef.current?.shown.find((message) => message.role === 'user')?.text;
      if (text) {
        leftBehindSessions.current.add(previousSession);
        toast.info(words('Your first line was not sent before you left the chat:'), { duration: Infinity, closeButton: true, position: 'top-center', description: <span data-el="chat.left-behind" className="block max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-words">{text}</span> });
      }
    }
    lastGoalSession.current = sessionId;
    setGoalError('');
    // Keep a pending first-line check alive across a conversation switch; its completion is
    // handled against the original session below, while a new draft gets its own controller.
    lookingAt.current = null;
    setGoalBusy(false);
    setGoalDrafting(null);
    waitingGoalEvents.addEventListener('change', refresh);
    return () => waitingGoalEvents.removeEventListener('change', refresh);
  }, [goalCards, sessionId]);
  const sendQueued = (): void => setTurnCompleted({ generation: sessionGenerationRef.current, sessionId: currentSessionRef.current });
  // CHAT-PICTURE-CHOICES — a picked card speaks through the same door as the box, with this render's own state.
  const sayRef = useRef<(line: string) => void>(() => {});
  const sayInChat = useCallback((line: string) => sayRef.current(line), []);
  const toDesign = useMemo(() => (client ? async (list: Choices, picked: readonly number[]): Promise<void> => {
    const href = await takeToDesign(client, list, picked, 'Drafts');
    window.location.assign(samePane(`/app${href.replace(/^([^?]*[^/?])(\?|$)/u, '$1/$2')}`)); // the pages are files of folders: the address ends with a slash
  } : null), [client]);
  // WORDS-WAIT-FOR-THE-PHOTO — a message sent while a file is on its way waits here and goes with it. More words join it.
  const [held, setHeld] = useState<{ session: string | null; text: string; personaId?: string; along: SentAlong; typedAt: number } | null>(null);
  const submitFromComposer = async (text: string, personaId?: string, along: SentAlong = {}, typedAt = Date.now()): Promise<void> => {
    if (uploads.list.length && (along.literal || !isMetaCommand(text))) {
      setHeld((before) => before ? { ...before, text: [before.text, text].filter(Boolean).join('\n'), along: { ...before.along, pages: [...before.along.pages ?? [], ...along.pages ?? []] } } : { session: sessionId, text, personaId, along, typedAt });
      return;
    }
    const pages = along.pages ?? [];
    if (personaId) return handleSubmit(text, false, true, personaId, pages, typedAt);
    const line = text.trim();
    if (daemonAvailable === false) return handleSubmit(text, false, along.literal, undefined, pages, typedAt);
    // while the first line is looked at, the next one waits in the queue, as during any answer
    if (turnActiveRef.current) return handleSubmit(text, false, along.literal, undefined, pages, typedAt);
    // one goal at a time: while its card is open or it is being started, the line goes back to the box (nothing is lost)
    if (goalBusy || goalDraft) { keepPages(pages); setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1 })); toast.info('Answer the goal card first'); return; }
    const entry = shell.desktop && messages.length === 0 && !pending && pendingAttachments.length + pages.length === 0 && !!line && !/^[:/]/.test(line)
      && composerPrefill?.text !== text && goalStartedIn.current !== sessionId && !goalStartedStored(sessionId);
    if (!entry) return handleSubmit(text, false, along.literal, undefined, pages, typedAt);
    setGoalBusy(true); setGoalError('');
    const stop = new AbortController();
    lookingAt.current = stop;
    setGoalDrafting({ stop, shown: [newUserMessage(text), { id: 'm-goal-drafting', role: 'assistant', text: '', streaming: true, timestamp: Date.now(), meta: { provider: config.provider } }] });
    setAbortController(stop);
    turnActiveRef.current = true;
    const drafted = (): void => {
      activeTurns.current.delete(sessionId);
      if (lookingAt.current === stop) {
        lookingAt.current = null;
        setGoalBusy(false);
        setGoalDrafting(null);
        setAbortController((c) => (c === stop ? null : c));
      }
    };
    // The decision belongs to the original conversation even if its page is replaced.
    // A line queued in the new conversation is released separately.
    // A draft that is no longer current is retained in its own card and announced, never sent to another conversation.
    const askedIn = sessionId;
    const useOriginalAcp = Boolean(acpRef.current && askedIn && config.baseUrl && !noLiveLine());
    let told = false;
    const leftBehind = (): void => {
      if (told || leftBehindSessions.current.has(askedIn)) return;
      told = true;
      leftBehindSessions.current.add(askedIn);
      toast.info(words('Your first line was not sent before you left the chat:'), { duration: Infinity, closeButton: true, position: 'top-center', description: <span data-el="chat.left-behind" className="block max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-words">{text}</span> });
    };
    // said when the person leaves, not when the answer nobody waits for has come
    stop.signal.addEventListener('abort', () => { setTimeout(() => { if (currentSessionRef.current !== askedIn) leftBehind(); }, 0); }, { once: true });
    const draft = await draftGoal(client, line, livingProject, stop.signal);
    // Stopped before anything was sent: the words go back to the box. Sent again as they are, they are a chat line.
    if (stop.signal.aborted && currentSessionRef.current === askedIn) { drafted(); setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1 })); sendQueued(); return; }
    if (stop.signal.aborted) { drafted(); sendQueued(); return; }
    if (!mounted.current && draft.kind !== 'goal') {
      drafted();
      if (!askedIn) { toast.error(words('The message was not sent because its conversation could not be found.')); sendQueued(); return; }
      sendQueued();
      markChatRunning(askedIn);
      let connection: AcpConnection | null = null;
      try {
        if (useOriginalAcp) {
          connection = client.connectAcp({ sessionId: askedIn });
          const ready = await connection.ready;
          if (ready !== askedIn) throw new Error('Chat session changed while connecting');
          await runChatTurnAcp(connection, text, { ...ctx, sessionId: askedIn }, { typedText: text, typedAt });
        } else {
          await runChatTurnStreaming(text, { ...ctx, sessionId: askedIn }, { projectId: livingProject });
        }
      } catch (error) {
        debugLog('desktop.goal-entry.send-failed', { sessionId: askedIn, reason: String(error) });
        toast.error(words('The message could not be sent. Return to its chat and try again.'), {
          duration: Infinity, closeButton: true,
          description: <span className="block max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-words">{text}</span>,
        });
      } finally {
        connection?.close();
        markChatDone(askedIn);
      }
      return;
    }
    if (currentSessionRef.current !== askedIn && draft.kind !== 'goal') {
      drafted();
      sendQueued();
      leftBehind();
      return;
    }
    if (draft.kind !== 'goal') { drafted(); return handleSubmit(text, true, false, undefined, [], typedAt); }
    let projects: EntryProject[] = [];
    if (!livingProject) {
      try { projects = (await client.fetchJson<{ projects?: EntryProject[] }>('/v1/projects')).projects ?? []; } catch { projects = []; }
    }
    if (stop.signal.aborted) {
      drafted();
      if (currentSessionRef.current === askedIn) setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1 }));
      sendQueued(); return;
    }
    drafted();
    const card: WaitingGoalDraft = { owner: goalCards, session: askedIn, text: line, draft, projects };
    if (askedIn) { goalCards.set(askedIn, card); waitingGoalEvents.dispatchEvent(new Event('change')); }
    if (currentSessionRef.current !== askedIn) { leftBehind(); sendQueued(); return; }
    setGoalDraft(card);
  };
  const heldNow = useRef(held); heldNow.current = held;
  useEffect(() => {
    // Another screen, or the page is put away: the words stand in the box again when the person comes back.
    const keep = (): boolean => { const text = heldNow.current?.text; if (!text) return false; saveSnapshot(snapshotKey('chatInput'), [text, loadSnapshot<string>(snapshotKey('chatInput'))].filter(Boolean).join('\n')); return true; };
    window.addEventListener('pagehide', keep);
    return () => {
      window.removeEventListener('pagehide', keep);
      if (keep()) toast.info(words('Not sent, because you left the chat before the file was there: {words}', { words: heldNow.current!.text.slice(0, 80) }));
    };
  }, []);
  useEffect(() => {
    if (!held) return;
    if (held.session && held.session !== sessionId) {
      // Never into another conversation.
      uploads.drop('all'); setHeld(null);
      toast.info(words('Not sent, because you left the chat before the file was there: {words}', { words: held.text.slice(0, 80) }));
      return;
    }
    if (uploads.list.length) return;
    setHeld(null);
    if (held.text.trim() || pendingAttachments.length || held.along.pages?.length) void submitFromComposer(held.text, held.personaId, held.along, held.typedAt);
  }, [held, uploads.list, sessionId]);
  sayRef.current = (line) => { void submitFromComposer(line); };
  const acceptGoal = async (goal: NonNullable<typeof goalDraft>, accepted: GoalDraftAccept): Promise<void> => {
    setGoalBusy(true); setGoalError('');
    const started = await startGoal(client, { goal: goal.text, projectId: accepted.projectId, doneWhen: accepted.doneWhen, deliverable: goal.draft.deliverable });
    setGoalBusy(false);
    if (!started.ok) { setGoalError(started.message); return; }
    debugLog('desktop.goal-entry.start', { run: started.run, project: accepted.projectId, checks: accepted.doneWhen.length, picked: !livingProject });
    if (goal.session) { goalCards.delete(goal.session); waitingGoalEvents.dispatchEvent(new Event('change')); }
    setGoalDraft(null);
    goalStartedIn.current = sessionId;
    try { markGoalStarted(window.localStorage, sessionId); } catch { /* the ref still holds it for this page */ }
    const run: StartedGoal = { run: started.run, goal: goal.text, projectId: accepted.projectId, doneWhen: accepted.doneWhen, deliverable: goal.draft.deliverable };
    // The run belongs to the project: this chat's Elan stage blooms when its organ forms. A picked project opens its own chat.
    if (accepted.projectId === livingProject) {
      try { rememberGoalRun(window.localStorage, sessionId, run); } catch { /* shown on this page only */ }
      setGoalRun({ sessionId, started: run });
      sendQueued();
    }
    else {
      // the page moves to the project's own chat: lines still waiting here go with it, in its box
      if (nextChats(queueRef.current).length) { try { window.sessionStorage.setItem(SHARE_PREFILL_KEY, nextChats(queueRef.current).map((entry) => entry.text).join('\n')); } catch { /* no storage: the lines stay on this page */ } }
      const project = { id: accepted.projectId, name: accepted.projectName ?? goal.projects.find((p) => p.id === accepted.projectId)?.name ?? accepted.projectId };
      let storage: Storage | null = null;
      try { storage = window.localStorage; } catch { storage = null; }
      // the project's fresh chat is where the goal runs: its next lines are chat (talk to the running work), not a new goal
      await startInProject(client, project, { storage, newSessionId: () => { const id = generateSessionId(); markGoalStarted(storage, id); rememberGoalRun(storage, id, run); return id; }, go: (url) => window.location.assign(samePane(url)) });
    }
  };

  useEffect(() => {
    setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'session-change' }));
  }, [sessionId]);

  const openedAgain = useChatAfterLock({ sessionId, client, config, cut: remoteSseTurnPlaceholderRef, busy: localTurnInFlightRef, setMessages, gone: words('A bot you removed') });
  // Phase B-4 follow-up (PWA chat streaming · 2026-05-06) — observer
  // for cross-tab consistency. Subscribes to the daemon chat-event
  // bus for the current sessionId; foreign turns (other tabs / other
  // clients posting to the same session) materialize as fresh
  // assistant placeholders here. Dedupe guard on
  // `localTurnInFlightRef` ensures the observer drops events that
  // duplicate the local POST stream (own-tab fanout). On sessionId
  // change the prior subscription is disposed and a fresh one mounts.
  useEffect(() => {
    if (!sessionId) return;
    if (!config.baseUrl) return;
    const dispose = runChatTurnObserver(client, sessionId, {
      isLocalTurnInFlight: () => localTurnInFlightRef.current,
      isAnsweredHere: (id) => answeredHere.current.has(id),
      provider: config.provider,
      onPlaceholder: ({ sessionId: turnSessionId }) => {
        setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-begin' }));
        const id = `m-obs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const placeholder: ChatMessage = {
          id,
          role: 'assistant',
          text: '',
          streaming: true,
          timestamp: Date.now(),
          meta: { provider: config.provider },
        };
        debugLog('webterm.chat.observer.placeholder', { id, turnSessionId });
        setMessages((prev) => [...prev, placeholder]);
        // CV-1 — SSE observer owns this turn's bubble; ACP listener
        // drops fanout for the same chunks (dual placeholder avoidance).
        remoteSseTurnPlaceholderRef.current = id;
        return id;
      },
      onPartialBlocks: (placeholderId, blocks) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === placeholderId ? { ...m, blocks } : m)),
        );
      },
      onFinalize: (placeholderId, finalMessage) => {
        setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-end' }));
        setMessages((prev) =>
          prev.map((m) => (m.id === placeholderId ? finalMessage : m)),
        );
        if (remoteSseTurnPlaceholderRef.current === placeholderId) {
          remoteSseTurnPlaceholderRef.current = null;
        }
      },
      onInterrupted: (placeholderId) => {
        setMessages((prev) => prev.map((m) => m.id === placeholderId
          ? { ...m, streaming: false, incomplete: true, meta: { ...m.meta, stopReason: 'interrupted' } }
          : m));
        if (remoteSseTurnPlaceholderRef.current === placeholderId) remoteSseTurnPlaceholderRef.current = null;
      },
      onError: (placeholderId, info) => {
        setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, {
          kind: 'error',
          payload: info,
        }));
        debugLog('webterm.chat.observer.error', {
          placeholderId,
          error: info.error,
        });
        // Tag the bubble so the user sees the failure mode without
        // wholesale dropping the partial render.
        setMessages((prev) =>
          prev.map((m) =>
            m.id === placeholderId
              ? {
                  ...m,
                  streaming: false,
                  incomplete: true,
                  meta: { ...m.meta, stopReason: info.error, ...(typeof info.failure === 'string' ? { failure: info.failure } : {}) },
                }
              : m,
          ),
        );
        if (remoteSseTurnPlaceholderRef.current === placeholderId) {
          remoteSseTurnPlaceholderRef.current = null;
        }
      },
    });
    return () => {
      dispose();
    };
  }, [client, sessionId, config.baseUrl, config.provider, openedAgain]);

  // Rich-dev-feedback opportunistic followup §6.2 #3 (2026-05-13) —
  // long-lived agent.status subscription. Mounts on sessionId/baseUrl
  // change so external CLI agent (claude-code / codex / future ACP)
  // transitions hydrate `<StatusChip>` in the latest assistant
  // message. accumulator routes `agent.status` envelopes into the
  // active message's blocks (same shape as M2 ThinkingBridge envelopes).
  // Currently the daemon-side source is the optional
  // `agentStatusStore` passed to `runNexus` — sub stays dormant
  // until a writer connects, then auto-activates with zero PWA-side
  // changes.
  useEffect(() => {
    if (!sessionId) return;
    if (!config.baseUrl) return;
    // ⛔⭐⭐⭐ **두 구독을 «한 연결»로** — 19차 `[F]`. 각각 열면 끝나지 않는 연결이 둘이 되고,
    //   그것이 브라우저 HTTP/1.1 한도(6)를 밀어 ***관측·위젯이 조용히 굶는다***(실측).
    //   서버가 `?topics=a,b` 를 이미 지원하므로 한 번 열고 `tee()` 로 갈라 준다.
    const dispose = client.subscribeChatFeedbackEvents(sessionId, {
      agentStatus: {
      onFeedback: (env) => {
        // Same accumulator path as runChatTurnStreaming's onFeedback:
        // merge into the latest assistant message's blocks. We attach
        // to whichever assistant message is most recently appended
        // (placeholder or finalized) so the chip lives next to the
        // current turn's text.
        setMessages((prev) => {
          if (prev.length === 0) return prev;
          for (let i = prev.length - 1; i >= 0; i--) {
            if (prev[i]!.role !== 'assistant') continue;
            const m = prev[i]!;
            const blocks: ChatBlock[] = Array.isArray(m.blocks) ? [...m.blocks] : [];
            const result = applyFeedbackEnvelope(blocks, env);
            if (result !== 'applied') return prev;
            const updated: ChatMessage = { ...m, blocks };
            return [...prev.slice(0, i), updated, ...prev.slice(i + 1)];
          }
          return prev;
        });
      },
      onNow: (now) => { setMessages((prev) => settleAgentStatuses(prev, now)); },
      onError: (info) => {
        debugLog('webterm.agent-status.error', info);
      },
      },
      // PLAN-chat-hud-multi-surface-port-2026-05-13 §4 M4 — HUD 세그먼트는
      // 메시지 목록을 안 건드리고 프로세스 전역 HUD 스토어로 간다(헤더 스트립).
      hudSegment: {
        onFeedback: (env) => dispatchHudSegmentEnvelope(env),
        onError: (info) => {
          debugLog('webterm.hud-segment.error', info);
        },
      },
    });
    return () => {
      dispose();
    };
  }, [client, sessionId, config.baseUrl]);

  // CV-1 (PLAN v1.2 §5 · 2026-05-07) — ACP foreign-turn observer.
  // Mounts an ACP WebSocket on the active sessionId and surfaces turns
  // started on **other surfaces** (webterm `:agent`, TUI, multi-agent
  // broadcasters) as fresh assistant placeholders. The SSE observer
  // above only sees turns that publish into the daemon `chatEventBus`
  // (chat REST `/v1/prompt/stream`); webterm `:agent` does not, so
  // ACP is the only path to mirror those.
  //
  // Dedupe gates (Q1=A1):
  //   • localTurnInFlightRef — chat tab's own POST; SSE owns the
  //     bubble and the ACP broadcaster fires the same chunks (dual-
  //     emit). Drop ACP fanout.
  //   • remoteSseTurnPlaceholderRef — SSE observer is mid-bubble for
  //     a foreign chat tab's turn; drop ACP fanout to avoid dual
  //     placeholders.
  // Webterm `:agent` turns hit neither gate, so ACP listener is the
  // exclusive owner of those bubbles.
  //
  // Webterm `:agent` now broadcasts explicit begin/end signals. The
  // foreign-turn observer keeps a 3s idle fallback for older ACP streams;
  // an explicit turn finalizes only when its end signal arrives.
  // The finalized bubble stays in history; the next turn gets a new one.
  useEffect(() => {
    if (!sessionId) return;
    if (!config.baseUrl) return;
    // MK #109711 — bare webchat host has no /v1/acp WS tunnel; SSE path only.
    if (noLiveLine()) return;
    let acp: ReturnType<typeof client.connectAcp> | null = null;
    try {
      // Multi-surface entry (CV-1 Phase E follow-up · 2026-05-07) —
      // pass `onSession` so the daemon-issued sid (from session/load
      // success OR session/new fallback) flows back into the
      // DaemonProvider's localStorage. Without this writeback, every
      // PWA tab races a stale localStorage sid; second tab can't
      // adopt the first tab's freshly-minted session.
      acp = client.connectAcp({
        sessionId,
        onSession: (issued) => {
          if (issued && issued !== sessionId) {
            debugLog('webterm.chat.acp.session-adopt', {
              previous: sessionId,
              issued,
            });
            if (currentSessionRef.current !== sessionId) return;
            adoptedSessionRef.current = issued;
            currentSessionRef.current = issued;
            props.onSessionAdopt?.(issued);
            takeGoalAlong(sessionId, issued);
            takeBotAlong(sessionId, issued, localStorage);
            takeDraftAlong(sessionId, issued);
            followSessionInAddress(sessionId, issued);
            setSessionId(issued);
          }
        },
      });
    } catch (e) {
      debugLog('webterm.chat.acp.connect-failed', { reason: String(e) });
      return;
    }
    const opened = acp;
    if (cutTurn.current?.sessionId === sessionId) acp.on('sessionUpdate', cutTurn.current.receive);
    const offUsage = acp.on('sessionUpdate', receiveContextUsage);
    const offHeld = acp.on('sessionUpdate', (frame) => { const rows = heldOfFrame(frame, sessionId); if (rows) setServiceHeld({ session: sessionId, rows }); });
    acpRef.current = acp;
    setAcpForAsk(acp);
    if (lostRef.current.sessionId !== sessionId) lostRef.current = { sessionId, attempt: 0, cutOff: null };
    const lost = lostRef.current;
    let current = true;
    const stopWatching = reopenWhenLost(acp, lost.attempt, () => { lost.attempt += 1; setAcpRound((n) => n + 1); });
    // What waits since a Stop: the page was opened or the service came back. What this page could not give away goes along.
    void (async () => {
      const at = await opened.ready;
      if (!current || (at !== undefined && at !== sessionId)) return;
      await handOver();
      const rows = await readHeldChats(opened, sessionId);
      if (current && rows) setServiceHeld({ session: sessionId, rows });
    })().catch((e) => { debugLog('webterm.chat.held.unread', { reason: String(e) }); });
    const missed = { waits: false, run: () => { void readMissed().catch((e) => { debugLog('webterm.chat.acp.catch-up-failed', { reason: String(e) }); }); } };
    catchUp.current = missed;
    const readMissed = async (): Promise<void> => {
      if (!await opened.ready || !current) return;
      lost.attempt = 0;
      if (cutTurn.current?.sessionId === sessionId) { missed.waits = true; return; }
      const r = await client.fetchJson<{ messages?: { role: string; content: string; botTurnOwner?: string }[] }>(`/v1/sessions/store/${encodeURIComponent(sessionId)}?ifExists=1`);
      const byId = await namesFor(client, r?.messages ?? []);
      if (!current || !r?.messages) return;
      const { cutOff } = lost;
      lost.cutOff = null;
      const now = Date.now();
      const stored = restorableChatMessages(r.messages, now, config, { byId, gone: words('A bot you removed') }).map((m) => ({ ...m, id: `back-${now}-${m.id}` }));
      setMessages((prev) => catchUpMessages(prev, stored, cutOff, localTurnInFlightRef.current));
    };
    if (acpRound > 0) missed.run();
    // ⛔⭐⭐⭐⭐ **관측의 «대체 통로»를 연다** — 19차 `[F]` · 2026-08-22 실측.
    //   HTTP 가 굶으면(SSE 가 커넥션 한도를 먹으면) `POST /v1/debug-logs/batch` 가 영영 큐에 서고
    //   ***관측이 통째로 사라진다.*** 그때 ***이 WebSocket 은 멀쩡히 돌고 있었다*** — 채팅이 됐다.
    //   🔑 제1원칙: 판정 결과가 흐르는 채널은 그 판정의 대상이 쓸 수 없어야 한다.
    //   ⚠️ 폴백일 뿐이다 — 정상 경로는 여전히 HTTP 다(배치·백프레셔가 거기 있다).
    const acpForFallback = acp;
    setDebugForwardFallback(async (body) => {
      const parsed = JSON.parse(body) as { records: unknown[] };
      await acpForFallback.send('elanous/debug-logs/ingest', { records: parsed.records });
      return true;
    });
    const dispose = runAcpForeignTurnObserver(acp, sessionId, {
      isLocalTurnInFlight: () => localTurnInFlightRef.current,
      isRemoteSseTurnInFlight: () => remoteSseTurnPlaceholderRef.current !== null,
      onAutomationLine: (text) => {
        setMessages((prev) => [...prev, { id: `m-auto-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, role: 'user', text, timestamp: Date.now() }]);
      },
      onPlaceholder: ({ sessionId: turnSessionId }) => {
        setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-begin' }));
        const id = `m-acp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const placeholder: ChatMessage = {
          id,
          role: 'assistant',
          text: '',
          streaming: true,
          timestamp: Date.now(),
          meta: { provider: config.provider },
        };
        debugLog('webterm.chat.acp.foreign-placeholder', { id, turnSessionId });
        setObservedTurnSession(turnSessionId);
        // The answer that the lost connection cut off is still being written: its whole text so far comes with this one.
        const { cutOff } = lost;
        lost.cutOff = null;
        setMessages((prev) => [...prev.filter((m) => m.id !== cutOff), placeholder]);
        return id;
      },
      onPartialBlocks: (placeholderId, blocks) => {
        // Mirror the SSE observer's text/blocks split: legacy `.text`
        // when only the streaming text grows; `.blocks` once any non-
        // text block (image / tool_use) lands.
        const textBlock = blocks.find((b) => b.kind === 'text') as
          | Extract<ChatBlock, { kind: 'text' }>
          | undefined;
        const hasNonTextBlock = blocks.some(
          (b) => b.kind === 'image' || b.kind === 'tool_use',
        );
        setMessages((prev) =>
          prev.map((m) =>
            m.id === placeholderId
              ? {
                  ...m,
                  ...(textBlock ? { text: textBlock.text } : {}),
                  ...(hasNonTextBlock ? { blocks } : {}),
                }
              : m,
          ),
        );
      },
      onFinalize: (placeholderId, info) => {
        setTurnBusyBanner((previous) => reduceTurnBusyBanner(previous, { kind: 'turn-end' }));
        setMessages((prev) => prev.map((message) => message.id === placeholderId
          ? {
              ...message,
              ...(info && (info.stopReason === 'aborted' || info.stopReason === 'cancelled') ? { blocks: stopTogetherCards(message.blocks) } : {}),
              streaming: false,
              ...(info ? {
                finalTextStart: Math.min(info.finalTextStart, message.text.length),
                incomplete: isIncompleteChatStopReason(info.stopReason),
                meta: { ...message.meta, stopReason: info.stopReason },
              } : {}),
            }
          : message));
        setObservedTurnSession((current) => current === sessionId ? null : current);
        if (isLost(opened)) lost.cutOff = placeholderId;
        debugLog('webterm.chat.acp.foreign-finalize', { placeholderId });
      },
    });
    return () => {
      current = false;
      stopWatching();
      offUsage();
      offHeld();
      dispose();
      setObservedTurnSession((current) => current === sessionId ? null : current);
      // ⛔ 연결이 죽은 뒤에도 폴백이 남아 있으면 «죽은 통로»로 보내며 조용히 실패한다.
      setDebugForwardFallback(null);
      try { acp?.close(); } catch { /* swallow */ }
      if (acpRef.current === acp) acpRef.current = null;
      setAcpForAsk(null);
    };
  }, [client, sessionId, config.baseUrl, config.provider, config.token, acpRound, receiveContextUsage]);

  const markRecommendedAnswersUsed = useCallback((result: AskUserQuestionResult): void => {
    if (result.answeredBy !== 'agent' || Object.keys(result.answers).length === 0) return;
    setMessages(previous => [...previous, { id: `recommended-${Date.now()}-${Math.random().toString(36).slice(2)}`, role: 'assistant', text: words('Recommended answers used'), timestamp: Date.now() }]);
  }, [setMessages, words]);

  // An inbound AskUserQuestion's "Chat about this" action fills the
  // mounted composer as well as the shared one-shot handoff.
  const askQuestion = useAskQuestion({
    acp: acpForAsk,
    onExpiry: markRecommendedAnswersUsed,
    onRequest: (id, request) => {
      if (!request.appInterview) return;
      const card = request.appInterview;
      setMessages(previous => previous.some(message => message.id === `app-question-${id}`) ? previous : [...previous, { id: `app-question-${id}`, role: 'assistant', text: '', timestamp: Date.now(), blocks: [{ kind: 'app_question', askId: id, card }] }]);
    },
    onResult: (id, result) => {
      setMessages(previous => previous.map(message => message.id !== `app-question-${id}` ? message : { ...message, blocks: message.blocks?.map(block => block.kind === 'app_question' ? { ...block, reply: result.interviewReply ?? { kind: 'skip' as const } } : block) }));
    },
    onComposerPrefill: (req) => {
      const first = req.questions[0];
      if (!first) return;
      const prefill = `[ Q: ${first.question.trim()} ]\n\n`;
      writeSharePrefill(prefill);
      setComposerPrefill((previous) => ({ text: prefill, id: (previous?.id ?? 0) + 1 }));
      toast.info(`💬 ${words('The question is in the message box.')}`);
    },
  });

  const toolApproval = useToolApproval({ acp: acpForAsk, sessionId });
  // A person who pressed Stop is not asked once more: the card closes. Work that ended by itself leaves a card to go on from; resuming asks again.
  const { pendingRequest: openQuestion, interrupt: closeQuestion, cancel: stopQuestion } = toolApproval;
  useEffect(() => {
    const signal = abortController?.signal;
    if (!signal || !openQuestion) return;
    const close = (): void => stopQuestion(openQuestion);
    signal.addEventListener('abort', close, { once: true });
    return () => signal.removeEventListener('abort', close);
  }, [abortController, openQuestion, stopQuestion]);
  const approvalHadActiveTurn = useRef(false);
  useEffect(() => {
    if (!openQuestion) { approvalHadActiveTurn.current = false; return; }
    if (pending || observingTurn) approvalHadActiveTurn.current = true;
    else if (approvalHadActiveTurn.current) closeQuestion(openQuestion);
  }, [openQuestion, pending, observingTurn, closeQuestion]);
  const writing = !!((pending || goalDrafting) && abortController) || observingTurn;
  const chatBot = useChatBot(client, sessionId);
  const deployConfirm = deployConfirmation(askQuestion.pendingRequest);
  const answerDeploy = (yes: boolean): void => { if (deployConfirm) askQuestion.submit({ answers: { confirm: yes ? deployConfirm.yes : deployConfirm.no } }); };
  // A card that waits is a turn that runs, also when nothing of its answer has come yet.
  const stopQuestionTurn = abortController ? handleStop : sessionId ? cancelTurn : undefined;
  const latest = useRef({ answerDeploy, stopQuestionTurn });
  latest.current = { answerDeploy, stopQuestionTurn };
  const { onQuestion } = props, { receivedAt: askedAt, choose: chooseAnswer } = toolApproval, deployAsk = deployConfirm?.question;
  useEffect(() => {
    onQuestion?.(openQuestion ? { tool: { request: openQuestion, receivedAt: askedAt, onChoose: chooseAnswer, onCancel: stopQuestion, onStop: () => latest.current.stopQuestionTurn?.() } }
      : deployAsk ? { deploy: { question: deployAsk, onYes: () => latest.current.answerDeploy(true), onNo: () => latest.current.answerDeploy(false) } } : null);
  }, [onQuestion, openQuestion, askedAt, chooseAnswer, stopQuestion, deployAsk]);
  useEffect(() => () => onQuestion?.(null), [onQuestion]);


  return (
    <div data-hq-capture-chat className="relative flex h-full flex-col" onPaste={handlePaste} onDragEnter={handleDragEnter} onDragLeave={handleDragLeave} onDragOver={handleDragOver} onDrop={handleDrop}>
      {compact && <AwayCard baseUrl={config.baseUrl} token={config.token ?? ''} />}
      {shareRetryId && <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
        <span>{words('Not uploaded: {why}', { why: shareRetryFiles.join(', ') || words('Shared file') })}</span>
        <button type="button" onClick={() => { shareHandoffRef.current = null; setShareRetryId(null); setShareRetryFiles([]); setShareRetryNonce((value) => value + 1); }} className="shrink-0 rounded border border-border px-2 py-1 font-medium hover:bg-accent">{words('Try again')}</button>
      </div>}
      {dropOverlay.visible && <ChatDropOverlay local={isBareWebChatOrigin()} />}
      {props.mobileSimple && compact && <MobileChatStatus minimal activity={props.mobileActivity ?? { kind: 'loading' }} decisions={null} title={isBareWebChatOrigin() ? null : props.conversationButton} menu={
        <div ref={moreRef} data-elanous-web-only className="relative shrink-0">
          <button type="button" aria-label={words('Chat menu')} aria-expanded={moreOpen} aria-controls="chat-mobile-menu" onClick={() => setMoreOpen((open) => !open)} className="rounded-lg p-1 hover:bg-muted">
            <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
          </button>
          {moreOpen && <div id="chat-mobile-menu" className="absolute right-0 top-full z-50 mt-2 flex max-h-[70dvh] w-[min(19rem,calc(100vw-1rem))] flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-popover p-3 shadow-lg">
            {/* bare 핸들 호스트는 홈·설정 페이지를 서빙하지 않는다 — 죽은 이동·무반응 버튼을 두지 않는다(JUD #113224). */}
            {!noLiveLine() && <nav aria-label={words('Go to')} className="flex gap-3 text-sm">
              <Link href="/" className="rounded px-2 py-1 hover:bg-muted">{words('Home')}</Link>
              <Link href="/settings" className="rounded px-2 py-1 hover:bg-muted">{words('Settings')}</Link>
            </nav>}
          </div>}
        </div>
      } />}
      {/* WEB-CHAT-MINIMAL-SURFACE (대표 11-17): the chat header is gone (id chip, branch, budget, voice, project removed;
          backup tag archive/pwa-pre-minimal-20261117). A compact screen keeps only its leading control (the list). */}
      {compact && !props.mobileSimple && props.leading && (
        <div data-elanous-chat-compact-header="" className="flex h-11 max-h-11 min-w-0 shrink-0 items-center gap-2 border-b border-border bg-background px-3 whitespace-nowrap">
          <div className="shrink-0">{props.leading}</div>
        </div>
      )}
      {props.mobileSimple && compact && ownApprovals && approvalCount > 0 && (
        <div className="shrink-0 px-3 py-1.5">
          <button type="button" aria-expanded={actionsOpen} aria-controls="chat-mobile-actions" onClick={() => setActionsOpen((open) => !open)} className="rounded-full border border-border bg-muted px-3 py-1 text-xs font-medium">
            {words('Waiting for you')} {approvalCount}
          </button>
        </div>
      )}
      {ownApprovals && (props.mobileSimple && compact ? (
        <div id="chat-mobile-actions">
          <ChatApprovalsChip mobileOpen={actionsOpen} onCount={setApprovalCount} />
        </div>
      ) : <ChatApprovalsChip />)}
      {/* PLAN-chat-hud-multi-surface-port-2026-05-13 §4 M4 — HUD strip.
          Empty-state renders nothing, so this row is invisible until the
          daemon mirror (M3) pushes its first segment. */}
      <div className="relative flex flex-1 min-h-0">
      <div className="relative flex min-w-0 flex-1 flex-col">
        {livingProject && <nav aria-label={words('Project views')} className="flex gap-4 border-b px-4 py-2">
          {projectTabs(messages).map((tab) => <button key={tab} type="button" aria-current={projectTab === tab ? 'page' : undefined} onClick={() => setProjectTab(tab)}>{tab}</button>)}
        </nav>}
        {livingProject && projectTab === 'Changes' && projectTabs(messages).includes('Changes') ? <div className="flex-1 overflow-y-auto p-4" aria-label={words('Changes')}>
          {messages.flatMap((message) => (message.blocks ?? []).filter((block) => block.kind === 'tool_diff').map((block) => block.kind === 'tool_diff' && <section key={block.blockId} className="mb-4"><h2 className="font-semibold">{block.filePath}</h2><pre className="overflow-x-auto text-xs">{block.hunks.flatMap((hunk) => hunk.lines.map((line) => `${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}${line.text}`)).join('\n')}</pre></section>))}
        </div> : <ElanStage organ={shownTeam?.chat === sessionId ? shownTeam.organ : null} onClose={() => setShownTeam(null)}>
          {/* DESKTOP-ELAN-STAGE — «Show» on the line of the team opens its stage (the conversation continues inside the captain tile);
              nothing opens it by itself. */}
          <AppQuestionSubmit.Provider value={(id, reply) => askQuestion.submit({ answers: {}, interviewReply: reply }, id)}><TakeToDesign.Provider value={toDesign}><SayInChat.Provider value={sayInChat}><DraftInChat.Provider value={(text) => setComposerPrefill((previous) => ({ text, id: (previous?.id ?? 0) + 1, restore: true }))}><ChatHistory messages={goalDrafting ? [...messages, ...goalDrafting.shown] : messages} pending={pending || !!goalDrafting || observingTurn || backBusy} waitingForPerson={!!openQuestion || !!askQuestion.pendingRequest} reading={reading} bot={chatBot} mobileSimple={!!(props.mobileSimple && compact)} onWeaveDraft={(id, choice, draft) => {
            setMessages(previous => previous.map(message => message.id !== id ? message : {
              ...message, blocks: message.blocks?.map(block => block.kind === 'weave_card_choice' && block.choice === choice ? { kind: 'weave_draft' as const, edited: true as const, draft } : block),
            }));
          }} onContinue={(message) => {
            if (!message.halfAnswer) return;
            void executeTurn(halfAnswerContinuation(message.halfAnswer.tools), true);
          }} onAskAgain={(question) => {
            setComposerPrefill((previous) => ({ text: question, id: (previous?.id ?? 0) + 1, takeBack: true })); // it stood there to be sent again
            void handleSubmit(question, true, true, undefined, [], Date.now());
          }} onNextStep={(text) => { void handleSubmit(text, true, true, undefined, [], Date.now()); }} onBackToMessage={(index) => { void backToMessage(index); }} /></DraftInChat.Provider></SayInChat.Provider></TakeToDesign.Provider></AppQuestionSubmit.Provider>
        </ElanStage>}
        <DashboardCardGrid messages={messages} />
        <MemberProposalCard api={memberBoardApi} />
        <ToolApprovalSheet
          request={toolApproval.pendingRequest}
          // The one Stop while a question waits (CEO 12-29): the row below has none then.
          onStop={stopQuestionTurn}
          receivedAt={toolApproval.receivedAt}
          onChoose={toolApproval.choose}
          onCancel={toolApproval.cancel}
          interruptedRequest={toolApproval.interruptedRequest}
          onDismissInterrupted={toolApproval.dismissInterrupted}
          onResume={() => {
            if (!toolApproval.goOnWithout()) return;
            void handleSubmit(words('Please continue the interrupted work. Ask for approval again before making changes.'));
          }}
        />
        {deployConfirm && <DeployConfirmCard question={deployConfirm.question}
          onNo={() => answerDeploy(false)}
          onYes={() => answerDeploy(true)} />}
        {turnBusyBanner && (
          <div
            role="alert"
            className="mx-4 mb-3 flex shrink-0 items-start justify-between gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-foreground"
            data-elanous-turn-busy-banner=""
          >
            <div>
              <p className="font-medium">{words('An answer is being written in this conversation')}</p>
              <p className="text-muted-foreground">{turnBusyBanner.message}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {turnBusyBanner.holder
                  ? words('It is being used by {name}.', { name: turnBusyBanner.holder })
                  : words('It is not known who is using it.')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTurnBusyBanner(null)}
              className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-amber-500/10 hover:text-foreground"
              aria-label={words('Dismiss')}
            >
              {words('Dismiss')}
            </button>
          </div>
        )}
        {/* «이 대화의 폴더» — 대화 열 바닥의 접힌 한 줄 (CHAT-PLACE-PANEL).
            가로 flex 행에 두면 w-full이 컨테이너 폭을 다 가져가 대화 본문을 폭 0으로
            밀어 채팅이 사라진다 — 대화 열 안 바닥에 둔다(r1 core). */}
        {livingProject && (
          <ChatPlacePanel sessionId={sessionId} client={client} projectId={livingProject} turn={pending || observingTurn} />
        )}
      </div>
      {livingProject && <ProjectKnowledgeAside key={livingProject} projectId={livingProject} />}
      </div>
      <ChatQueueChips
        queue={nextChats(visibleQueue)}
        held={heldList}
        onRemove={(id) => { dropHeld(queueRef.current.flatMap((entry) => entry.id === id && entry.heldId ? [entry.heldId] : [])); updateQueue(removeChat(queueRef.current, id)); }}
        onClear={() => { dropHeld([...heldRows.map((row) => row.id), ...queueRef.current.flatMap((entry) => entry.heldId ? [entry.heldId] : [])]); updateQueue(clearChatQueue()); }}
        turn={writing ? toolApproval.pendingRequest || teamStops ? {} : { onStop: handleStop } : null}
        open={shownAbove === 'queue'}
        onToggle={() => setShownAbove((shown) => shown === 'queue' ? null : 'queue')}
      />
      {sessionId && <TeamLine key={`team-${sessionId}`} client={client} sessionId={sessionId} busy={pending || observingTurn} stopSentences={stopSentences} onStoppable={setTeamStops}
        {...(writing && !toolApproval.pendingRequest ? { onStopAnswer: handleStop } : {})}
        shown={shownTeam?.chat === sessionId ? shownTeam.organ : null} {...(!props.mobileSimple ? { onShow: (organ: string | null) => setShownTeam(organ ? { chat: sessionId, organ } : null) } : {})} />}
      {goalRun && goalRun.sessionId === sessionId ? <ChatGoalRun key={goalRun.sessionId} client={client} sessionId={goalRun.sessionId} first={goalRun.started} />
        // Back after the app was closed: an empty chat shows the project's newest run; the chat the app opens with, the last day's.
        : shell.desktop && sessionId && messages.length === 0 && !pending && !goalDraft && !goalDrafting && restoredSession === sessionId && (livingProject || arrivedIn.current === sessionId)
          && <ChatGoalRun key={`last-${sessionId}`} client={client} sessionId={sessionId} first={null} lookFor={{ project: livingProject }} />}
      {goalDraft && goalDraft.owner === goalCards && goalDraft.session === sessionId && (
        <div className="mx-4 mb-2">
          <GoalDraftCard goal={goalDraft.text} draft={goalDraft.draft.doneWhen} deliverable={goalDraft.draft.deliverable} projectId={livingProject}
            projects={goalDraft.projects} desktop={shell.desktop} busy={goalBusy} error={goalError}
            onAccept={(accepted) => void acceptGoal(goalDraft, accepted)}
            onChat={() => { const text = goalDraft.text; if (goalDraft.session) { goalCards.delete(goalDraft.session); waitingGoalEvents.dispatchEvent(new Event('change')); } setGoalDraft(null); void handleSubmit(text, true, false, undefined, [], Date.now()); }} />
        </div>
      )}
      <ScreenStartCard
        prompt={screenStartPrompt}
        running={screenRunning}
        planning={screenPlanning}
        onApprove={() => { setScreenStartPrompt(null); const resolve = screenApprovalRef.current; screenApprovalRef.current = null; resolve?.(true); }}
        onDecline={() => { setScreenStartPrompt(null); const resolve = screenApprovalRef.current; screenApprovalRef.current = null; resolve?.(false); }}
        onStop={() => { screenGate.escape(); screenGate.escape(); }}
      />
      <SideQuestion key={sessionId ?? 'new'} context={ctx} open={shownAbove === 'side'} onInsert={(answer) => {
        const inserted = { ...answer, id: `side-answer-${Date.now()}-${Math.random().toString(36).slice(2)}`, timestamp: Date.now() };
        append(inserted);
        if (sessionId) {
          rememberPendingSideAnswer(sessionId, inserted);
          void client.fetchJson<{ waits?: boolean }>(`/v1/sessions/store/${encodeURIComponent(sessionId)}/messages`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ role: 'assistant', content: answer.text }),
          }).then((result) => {
            if (!result?.waits) forgetPendingSideAnswer(sessionId, answer.text);
          }).catch(() => {});
        }
      }} />
      <SpeakingNow />
      <UploadsWaiting uploads={uploads.list} words={held ? held.text : null} onAgain={uploads.again} onWithout={() => uploads.drop('failed')} onRemove={uploads.drop} />
      <ChatInput
        disabled={backBusy}
        responseActive={pending || goalBusy}
        writing={writing}
        canSubmitBot={() => daemonAvailable !== false && !turnActiveRef.current && nextChats(queueRef.current).length === 0 && !goalBusy && !goalDraft}
        screenGate={screenGate}
        notepadContext={messages.at(-1)?.text}
        onSubmit={(text, personaId, along) => submitFromComposer(text, personaId, along)}
        talksTo={chatBot?.name}
        takesPages
        tools={<>
          <SideQuestionButton open={shownAbove === 'side'} onToggle={() => setShownAbove((shown) => shown === 'side' ? null : 'side')} />
          <OwnToolServersButton />
          <ContextRoom key={sessionId ?? 'new'} report={contextReport?.session === sessionId ? contextReport : null}
            breakdown={contextBreakdown?.session === sessionId ? contextBreakdown.items : []} request={requestUsage?.session === sessionId ? requestUsage : null} />
        </>}
        prefill={composerPrefill}
        attachments={pendingAttachments}
        onAttached={handleAttached}
        onPicked={(files) => { void uploadTransferFiles(extractPickedFiles(files)); }}
        uploading={uploads.list.length > 0}
        onLocalFiles={isBareWebChatOrigin() ? (files) => { void attachLocalFiles(files); } : undefined}
        onRemoveAttachment={handleRemoveAttachment}
        {...drawing.box}
        onListFiles={acpForAsk && sessionId
          ? async (query) => {
              // PWA Phase 2·A — daemon ACP `elanous/fs/list` 호출.
              const result = await acpForAsk.send('elanous/fs/list', {
                sessionId,
                query,
                limit: SIDE_CHAT_POLICY.file_snapshot_max,
              }) as { cwd?: string; entries?: Array<{ name?: string; isDir?: boolean; relPath?: string }> };
              const entries = (result.entries ?? [])
                .filter((e): e is { name: string; isDir: boolean; relPath: string } =>
                  typeof e?.name === 'string' && typeof e?.isDir === 'boolean' && typeof e?.relPath === 'string')
                .map((e) => ({ name: e.name, isDir: e.isDir, relPath: e.relPath }));
              return { cwd: result.cwd ?? '', entries };
            }
          : undefined}
        onListSkills={acpForAsk && sessionId
          ? async (query) => {
              const result = await acpForAsk.send('elanous/skills/list', {
                sessionId,
                query,
              }) as { entries?: Array<{ name?: string; description?: string }> };
              const entries = (result.entries ?? [])
                .filter((e): e is { name: string; description: string } =>
                  typeof e?.name === 'string' && typeof e?.description === 'string')
                .map((e) => ({ name: e.name, description: e.description }));
              return { entries };
            }
          : undefined}
      />
      {/* M6 PR 2 — debug-tap drawer. Mounts only when the URL opted in
          via `?debug-tap=on`; close button collapses it AND turns off
          debug-tap for subsequent turns (drawerOpen drives the runtime
          flag too). Small reopen handle appears when closed so the
          user can re-expand without navigating. */}
      {debugTapInitiallyOn && (
        <>
          <DebugTapDrawer
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            lines={debugLines}
          />
          {!drawerOpen && (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              data-elanous-debug-tap-reopen=""
              className={cn(
                'fixed bottom-3 right-3 z-40 rounded-full border border-border bg-card px-3 py-1.5',
                'text-[11px] font-mono text-muted-foreground shadow hover:bg-muted hover:text-foreground',
              )}
              aria-label="Reopen debug drawer"
              title="Reopen Debug Tap drawer"
            >
              ⌁ debug ({debugLines.length})
            </button>
          )}
        </>
      )}
      {/* M4 of PLAN-ask-user-question-cross-surface-2026-05-13 — modal
          for inbound `elanous/ask/request`. `pendingRequest` 가 non-null
          일 때만 Dialog open · close 는 cancel/submit 시 자동. */}
      <AskQuestionSheet
        request={deployConfirm ? null : askQuestion.pendingRequest}
        submitLabel={props.mobileSimple && compact ? 'Create as is' : undefined}
        onSubmit={(result) => {
          if (askQuestion.submit(result)) markRecommendedAnswersUsed(result);
        }}
        onCancel={askQuestion.cancel}
        onChatAboutThis={askQuestion.chatAboutThis}
      />
    </div>
  );
}
