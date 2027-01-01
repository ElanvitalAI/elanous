import type { AppCard } from '../../../../src/maturity/desktop-apps';
import type { ScheduleProposal } from '../../../../src/domains/chat-schedule-types';
import type { ContextSource } from '../components/chat/context-sources';
import type { BrowserFacts } from './browser-activity';
import type { DeployResult } from './chat-deploy';
import type { FoundValues } from './found-values';
import type { InlineDecision } from './rich-widgets';
import type { terminalSnapshot } from './terminal-activity';
import type { SourceUsage } from './source-usage';
import type { TogetherCardData } from './together-card';

export type ChatRole = 'user' | 'assistant' | 'system' | 'meta';

/** Phase B-2 / B-3 (PWA chat streaming · 2026-05-06) — multimodal
 *  block primitives.
 *
 *  - `text` (B-1/B-2) — streaming-friendly cumulative text. The
 *    accumulator updates one text block in place from each text-delta.
 *  - `image` (B-2) — inline media surfaced from a tool_result whose
 *    convention matched `{mediaType, dataB64}` (B-2.5 daemon emit).
 *  - `tool_use` (B-3) — agent tool-loop status pill. Pushed when the
 *    SSE `tool-call` event arrives; mutated in place when the matching
 *    `tool-result` event lands so the pill flips running → done/error.
 *    Carries `args` for the expand/collapse details panel + `summary`
 *    for the collapsed 1-line state. */
export interface McpAppPayload {
  html: string;
  connectDomains?: string[];
  resourceDomains?: string[];
}

export type ChatBlock =
  | { kind: 'organ_run'; receipt: import('../../../../src/feedback/envelope').OrganRunReceipt; result?: Record<string, unknown>; seq: number }
  | { kind: 'harness_ask'; acceptanceId: string }
  | { kind: 'deploy_result'; toolId: string; result: DeployResult }
  | { kind: 'text'; text: string }
  | { kind: 'image'; src: string; mediaType: string; alt?: string; attachment?: true }
  /** SENT-FILE-BY-ITS-NAME — a file the person sent, by its place in the computer's store of attachments. */
  | { kind: 'file'; place: string }
  /** DESKTOP-CHAT-RICH-WIDGETS — a CSV/TSV table a tool returned (the file the turn wrote) · rendered as a sheet. */
  | { kind: 'creative_widget'; id: string }
  /** DESKTOP-APPS-FIND-RUN PR3 — an app the `app_card` tool showed: a card with Run (AppCardWidget). */
  | { kind: 'app_card'; app: AppCard }
  | { kind: 'app_question'; askId: string; card: import('../../../../src/graph-runner/app-build/bounded-interview').BoundedInterviewCard; reply?: import('../../../../src/graph-runner/app-build/bounded-interview').BoundedInterviewReply }
  | { kind: 'my_app'; id: string }
  | { kind: 'schedule'; proposal: ScheduleProposal }
  | { kind: 'drawing'; toolId: string; change: import('../../../../src/design/drawing-change').DrawingChange }
  /** DRAW-TOGETHER — the person asked for a drawing: the sheet opens while the answer is written; later it is a card. */
  | { kind: 'sketch'; toolId: string; wish: string }
  /** CHAT-EDITS-A-PICTURE — the new picture an account of the person made from one of this chat. */
  | { kind: 'made_picture'; toolId: string; picture: import('../../../../src/works/made-picture').MadePicture }
  | { kind: 'feature'; toolId: string; card: import('./feature-card').FeatureCardData }
  | { kind: 'schedule_error'; reason: string }
  /** CANVAS-CHAT-TO-CANVAS — a Weave draft the chat drew (`author_weave`) · WeaveDraftCard (small canvas · five checks · open in Weave). */
  /** `edited`: this draft is one card changed from the draft before it, so «undo» right after it goes back to that one. */
  | { kind: 'weave_draft'; edited?: true; draft: import('../../../../src/graph-v2/author/chat-weave-types').WeaveDraftCard }
  | { kind: 'weave_draft_error'; reason: string }
  | { kind: 'weave_card_choice'; choice: import('../../../../src/graph-v2/author/chat-weave-types').WeaveCardChoice }
  /** COEVO-CHAT-CARD-THREE-DOORS — a computer-use result card (rtcu.output-card@1) · OutputCardView (three doors · correction). */
  | { kind: 'output_card'; card: import('./output-card').OutputCard }
  | { kind: 'together'; card: TogetherCardData; toolCallId?: string }
  | { kind: 'sheet'; name: string; source: 'csv' | 'tsv'; text: string }
  /** DESKTOP-CHAT-RICH-WIDGETS round 2 — values a tool read off a page (its structured `values`) · crop + chips + source.
   *  The browser's own steps are left to the in-chat browser card, which uses the same pieces. */
  | { kind: 'found_values'; toolId: string; found: FoundValues }
  /** DESKTOP-CHAT-RICH-WIDGETS round 2 — an .xlsx/.xls workbook a tool returned (base64) · a sheet with a tab picker. */
  | { kind: 'workbook'; name: string; data: string }
  | { kind: 'decision'; card: InlineDecision }
  | { kind: 'pdf'; href: string; pages?: number }
  /** DESKTOP-HTML-ARTIFACT-WIDGET — an HTML report a tool named (text/html) · rendered as HtmlArtifactCard. */
  | { kind: 'html'; href: string; title?: string }
  /** DEMO-1121-WEBCHAT-CITATION (0.3.30 · 대표 11-19 용평 데모 핵심) — 근거 인용 블록.
   *  계약 정본 = ChatCitation.sim.test.tsx (red-first · 시험이 재료보다 우선):
   *  quote(원문 구절) · sourceLabel(출처명 · 콘텐츠 데이터) · url(웹 근거 링크) ·
   *  locator(원문 위치 · 예: 'paragraph 3'). 렌더는 ChatMessage.tsx 의
   *  CitationBlockView — 컨테이너 data-elanous-citation · 영문 UI 라벨 'Source:'. */
  | { kind: 'terminal_run'; toolId: string; terminal: NonNullable<ReturnType<typeof terminalSnapshot>> }
  | { kind: 'citation'; quote: string; sourceLabel: string; url?: string; locator?: string }
  | {
      kind: 'tool_use';
      id: string;
      name: string;
      status: 'running' | 'done' | 'error';
      /** Why the tool did not do its work, read from its own answer (only with `error`). */
      readonly failure?: import('../../../../src/acp/tool-outcome').ToolFailure;
      readonly startedAt?: number;
      readonly endedAt?: number;
      args?: Record<string, unknown>;
      summary?: string;
      sources?: ContextSource[];
      /** DESKTOP-SIMPLE-MODE — page facts of a desktop_browser_* step (the chat's browser widget reads them). */
      browser?: BrowserFacts;
    }
  | {
      kind: 'mcp_app';
      toolId: string;
      toolName: string;
      screenUrl: string;
      /** ⭐ 이 화면을 만든 툴 호출의 원 결과. 규범상 호스트가 «초기 상태»로 위젯에 밀어야 한다
       *  (`ui/notifications/tool-result`). 이 값이 블록에 없으면 밀 것이 없다. */
      toolResult?: unknown;
      html?: string;
      connectDomains?: string[];
      resourceDomains?: string[];
      fallbackText?: string;
    }
  // M3 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) — Feedback
  // Envelope-derived blocks. Merge key is the envelope `blockId`
  // (stable across phases) so start/delta/end mutate one entry rather
  // than appending duplicates.
  | {
      kind: 'agent_thinking';
      blockId: string;
      msg: string;
      /** true when the last envelope was phase='end'. Renderer flips
       *  pulse → ✓ checkmark. */
      done: boolean;
      metrics?: { elapsedMs: number; tokenCount: number };
      asciiFallback?: readonly string[];
    }
  | {
      kind: 'agent_status';
      blockId: string;
      agentId: string;
      status: 'running' | 'queued' | 'error' | 'done';
      lastEvent?: string;
    }
  | {
      kind: 'agent_plan';
      blockId: string;
      ref: string;
      steps: Array<{
        text: string;
        status: 'pending' | 'in-progress' | 'done' | 'skipped';
      }>;
      activeIndex?: number;
    }
  // M4 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) — tool.diff
  // and tool.search-hit. Same blockId merge: an Edit/Write tool dispatch
  // pushes one envelope per diff (phase=end), and a Grep/OmniSearch
  // stream phase=delta envelopes with the cumulative hit list. PWA
  // surfaces both as collapsible blocks; M5 wires the actual emit
  // callers on the daemon side.
  | {
      kind: 'tool_diff';
      blockId: string;
      filePath: string;
      language?: string;
      hunks: Array<{
        oldStart: number;
        oldLines: number;
        newStart: number;
        newLines: number;
        lines: Array<{ kind: 'add' | 'del' | 'ctx'; text: string }>;
      }>;
      parentToolCallId?: string;
    }
  | {
      kind: 'tool_search_hits';
      blockId: string;
      query: string;
      hits: Array<{
        filePath: string;
        line: number;
        column?: number;
        snippet: string;
        contextBefore?: string[];
        contextAfter?: string[];
      }>;
      /** Cumulative hit count — may exceed `hits.length` when the
       *  server stops streaming raw hits past a cap (truncation). */
      accumCount: number;
      /** Server-side truncation (hit cap reached). */
      truncated?: boolean;
      parentToolCallId?: string;
    }
  // M5 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) — tool
  // runtime progress streams (bash stdout/stderr, HTTP body chunks,
  // large file reads). Lines accumulate across phase=delta envelopes
  // so the user sees the running tail. phase=end flips `done` and
  // records the final exitCode.
  | {
      kind: 'tool_progress';
      blockId: string;
      parentToolCallId?: string;
      stream: 'stdout' | 'stderr' | 'http' | 'generic';
      lines: string[];
      bytesSoFar?: number;
      exitCode?: number;
      done: boolean;
    }
  // M6 PR 1 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) —
  // session-level debug.log mirror block, populated by the
  // `debug.line` envelopes the daemon emits when the PWA opted in via
  // `/chat?debug-tap=on`. One block per session (shared blockId
  // `<sid>:debug:session`); `<DebugTapDrawer>` (M6 PR 2) reads the
  // ring out-of-band so the drawer can live at chat-shell level. Ring
  // cap matches the daemon-side bridge (200 entries · drop oldest).
  | {
      kind: 'debug_session';
      blockId: string;
      lines: Array<{
        seq: number;
        category: string;
        event: string;
        data?: unknown;
        loggedAt: number;
      }>;
    }
  // Opportunistic followup §6.2 #6 (2026-05-13) — `perf.tick`
  // rolling metric stream. One block per session (`<sid>:perf:
  // session`), populated by the daemon's per-turn PerfTicker.
  // Samples cap at 60 (1 minute @ 1Hz) — older samples drop oldest.
  // Renderer `<PerfTickSparkline>` reads the sample list and draws
  // one SVG line per distinct metric name.
  | {
      kind: 'perf_session';
      blockId: string;
      samples: Array<{
        seq: number;
        metric: string;
        value: number;
        unit?: string;
        emittedAt: number;
      }>;
    };

export interface ChatPersonaIdentity {
  personaId: string;
  displayName: string;
  avatarUrl?: string;
  brandColor?: string;
}

export interface ChatMessage {
  finalAnswerCheckText?: string;
  id: string;
  role: ChatRole;
  /** Plain-text rendering — kept as the legacy default for user/meta
   *  messages and for assistant messages that contain only text. When
   *  `blocks` is present + non-empty, ChatMessageView renders the
   *  blocks union and ignores `text`. */
  text: string;
  /** This assistant placeholder is still receiving chunks. */
  streaming?: boolean;
  /** Partial text from a stopped or failed turn must stay folded. */
  incomplete?: boolean;
  /** The line to the service is lost while this answer is written; the page is opening it again. */
  lineLost?: boolean;
  halfAnswer?: { turnId: string; tools: Array<{ id: string; name: string; state: string }> };
  /** End of interim prose before the last tool call. */
  finalTextStart?: number;
  /** What a long answer had found so far when it went on looking. Shown while it streams; the finished answer says it itself. */
  interimText?: string;
  /** DEMO-WORKED-FOR (예행 3 D13) — when the user's turn started (the final message's `timestamp` is its END, so a 39 s
   *  turn whose one tool ran 1 s read «Worked for 1s»). «Worked for» counts from here. */
  turnStartedAt?: number;
  /** Multimodal block list (Phase B-2). Absent on legacy messages.
   *  Used by `runChatTurnStreaming` to attach image content emitted
   *  via the SSE `image-block` event. */
  blocks?: ChatBlock[];
  timestamp: number;
  /** The selected bot identity travels with each assistant answer so history does not lose its speaker. */
  persona?: ChatPersonaIdentity;
  /** ⭐ 이 메시지가 «어느 터미널과의» 대화인가 (웹터미널 Chat Dock 전용 · 다른 서피스는 안 채운다).
   *  ⛔ 없으면 배지를 안 그린다 — 채팅 페이지 등 터미널이 없는 화면의 렌더는 그대로다.
   *  📏 왜 필요한가(대표 2026-08-17): 탭을 바꾸면 부제만 바뀌고 «대화는 그대로 남아»,
   *     18:00:39 의 `btop` 문답이 실제로는 `preview-1` 과의 것인데 화면에는
   *     `self_8f9da868` 과 나눈 것처럼 보였다. 대화 자체가 상대를 말해야 한다. */
  terminalId?: string;
  // optional metadata for assistant turns (provider · model · stopReason · tokens · mirror origin)
  meta?: { provider?: string; model?: string; stopReason?: string; /** why the answer failed (lib/answer-failure.ts) */ failure?: string; mirrored?: 'repl'; systemLevel?: 'note' | 'error' };
  /** Counts from this turn's existing research tool results. */
  sourceUsage?: SourceUsage;
}
