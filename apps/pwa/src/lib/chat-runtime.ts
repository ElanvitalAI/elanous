/**
 * Chat turn runtime — ACP `session/prompt` by default, SSE `/v1/prompt/stream`
 * when ACP is unavailable. Public chat commands and HUD APIs are re-exported here.
 */

import { besidePage } from './beside-page';
import { toolFailure, type ToolFailure } from '../../../../src/acp/tool-outcome';
import type { ConductorTurnMeta } from './conductor-view';
import { terminalSnapshot } from './terminal-activity';
import { cardTextFromToolOutput } from './elanous-card';
import { citationBlocksFromToolOutput } from './elanous-citation';
import { parseDeployResult } from './chat-deploy';
import { contextSources } from '../components/chat/context-sources';
import type {
  AcpConnection,
  AcpFrame,
  DaemonClient,
  PromptUserContentBlock,
} from './daemon-client';
import { applyFeedbackEnvelope } from './feedback-block-accumulator';
import { maybeDispatchHudEnvelope } from './chat-hud-store';
import type { ChatRuntimeContext } from './chat-meta-commands';
import type { ChatBlock, ChatMessage, McpAppPayload } from './chat-message-types';
import { parseElanousFeedbackEnvelope } from './elanous-feedback-envelope';
import { chatProjectId } from './daemon-session';
import { randomId } from './random-id';
import { debugLog } from './debug';
import { chatBotUnavailableReason, chatPersonaMemoryless, selectedChatPersona, type ChatPersona } from './chat-persona';
import type { PromptResponse } from './daemon-client';
import { addSourceUsage, hasSourceUsage, mergeSourceUsage, readSourceUsage, type SourceUsage } from './source-usage';

import { isMcpAppHtmlMime } from '../../../../src/tool-runtime/mcp-app-mime';
import { mcpResultImages, mcpAppResourceUriOf } from '../../../../src/feedback/media';

import { creativeWidgetId } from '../../../../src/creative/widget-contract';
import { appCardFromToolOutput } from '../../../../src/maturity/desktop-apps';
import { featureCardFromOutput } from './feature-card';
import { madePictureFromOutput } from '../../../../src/works/made-picture';
import { drawingChangeFromOutput } from '../../../../src/design/drawing-change';
import { sketchFromOutput } from '../../../../src/design/sketch-card';
import { mcpResultDecisions, mcpResultPdfs, mcpResultSheets, scheduleErrorFromOutput, scheduleProposalFromOutput, weaveDraftFromOutput, weaveChoiceFromOutput, isAuthorWeaveTool } from './rich-widgets';
import { mcpResultHtmls } from './html-artifact';
import { outputCardFromToolOutput } from './output-card';
import { phoneWidthNow } from './phone-width';
import { foundValuesFromOutput } from './found-values';
import { mcpResultWorkbooks } from './workbook';
import { browserFactsFromOutput, browserVerb, type BrowserFacts } from './browser-activity';
import { togetherCardFromResult } from './together-card';
import { stopTogetherCards } from './together-stop';

export { mcpResultImages, mcpAppResourceUriOf };
export {
  __resetHudStateForTest,
  dispatchHudSegmentEnvelope,
  getHudSegmentsSnapshot,
  subscribeHudSegments,
} from './chat-hud-store';
export {
  dispatchMeta,
  formatBudgetLine,
  formatHistoryLines,
  isInAppMetaCommand,
  isMetaCommand,
  META_COMMANDS,
  META_HANDLERS,
} from './chat-meta-commands';
export type { ChatRuntimeContext, MetaResult } from './chat-meta-commands';
export type { ChatBlock, ChatMessage, ChatRole, McpAppPayload } from './chat-message-types';

function chatPersonaId(sessionId: string): string | undefined {
  return typeof localStorage === 'undefined' ? undefined : selectedChatPersona(sessionId, localStorage);
}

async function chatPersonaIdentity(
  sessionId: string,
  client: Pick<DaemonClient, 'fetchJson'>,
  selectedId?: string,
): Promise<ChatPersona | undefined> {
  const personaId = selectedId ?? chatPersonaId(sessionId);
  if (!personaId) return undefined;
  try {
    const response = await client.fetchJson<{ persona?: ChatPersona }>(`/v1/personas/${encodeURIComponent(personaId)}`);
    return response.persona?.personaId === personaId ? response.persona : undefined;
  } catch {
    return undefined;
  }
}

/** DESKTOP-SIMPLE-MODE — the largest browser capture (base64 chars ≈ 450 KB PNG) the transcript keeps for the widget;
 *  a bigger one keeps only its page facts. */
const BROWSER_CAPTURE_MAX_CHARS = 600_000;
/** The status of a finished call. The tool's own answer can say it failed while the wire says «completed» (an older service, another agent). */
function settled(ok: boolean, rawOutput: unknown): { status: 'done' | 'error'; failure?: ToolFailure } {
  const why = toolFailure(rawOutput) ?? (ok ? null : 'failed');
  return why ? { status: 'error', failure: why } : { status: 'done' };
}

/** The page facts of a desktop_browser_* result (null for any other tool) — the same on every chat path. */
const browserFactsOf = (toolName: string, rawOutput: unknown): BrowserFacts | null =>
  browserVerb(toolName) ? browserFactsFromOutput(rawOutput, BROWSER_CAPTURE_MAX_CHARS) : null;

/** An interrupted turn has no final answer for the minimal chat surface. */
export function isIncompleteChatStopReason(reason: string | undefined): boolean {
  return reason !== undefined
    && !['end_turn', 'stop_sequence', 'completed', 'refusal'].includes(reason);
}

/** ⛔⭐⭐ FeedbackEnvelope 이 `agent_thought_chunk` 「위에」 실려 올 때의 «머리 줄».
 *
 *  📏 형식의 canonical 은 `src/acp/elanous-extensions.ts` 의 `formatElanousFeedbackEnvelope` 이다:
 *  ```
 *  [elanous/feedback/emit] <blockId>
 *  <FeedbackEnvelope JSON>
 *  <<elanous-feedback-end <blockId>>>
 *  ```
 *  이 모듈은 PWA-local `parseElanousFeedbackEnvelope`로 세 줄 전체를 검증한 뒤,
 *  유효한 payload만 기존 블록 누산기로 보낸다. 봉투 모양이지만 깨진 입력은 생각 렌더러에
 *  전달하지 않아 원시 마커가 새지 않는다. */
const FEEDBACK_ENVELOPE_HEAD = /^\[elanous\/feedback\/[a-zA-Z]+\] /;
/** H-1 (CONTEXT-OWNER-ISOLATION-AUDIT 2026-11-18) — the daemon also rides terminal envelopes on this
 *  channel; `terminalFrame` is an all-sessions fan-out of every TUI screen (`src/acp/server.ts`
 *  all-sessions term-frame broadcaster). They belong to the TUI mirror, never to a chat transcript. */
const TERM_ENVELOPE_HEAD = /^\[elanous\/term\/[a-zA-Z]+\]/;
/** H-1 — provisional per-turn cap on thought text kept in the transcript (64 KiB of UTF-16 units). */
const ACP_THOUGHT_MAX_CHARS = 65536;

/** Read structured build identity from the same tool-result envelopes used for saved chat history. */
function myAppFromToolOutput(raw: unknown, depth = 0): string | undefined {
  if (depth > 5) return undefined;
  if (typeof raw === 'string') { try { return myAppFromToolOutput(JSON.parse(raw), depth + 1); } catch { return undefined; } }
  if (!raw || typeof raw !== 'object') return undefined;
  const row = raw as Record<string, unknown>;
  if (typeof row.myApp === 'string' && /^(?:hosted|page):[a-z0-9][a-z0-9-]{0,62}$/u.test(row.myApp)) return row.myApp;
  for (const value of [row.structuredContent, row.result, ...(Array.isArray(row.content) ? row.content.map(item => item?.type === 'text' ? item.text : undefined) : [])]) {
    const id = myAppFromToolOutput(value, depth + 1);
    if (id) return id;
  }
  return undefined;
}

/** REL9p — a tool answer's ```elanous-card``` blocks become their own text block (rendered as cards).
 *  Every place that finishes a tool block calls this, like `mcpResultImages` — the pill never shows output. */
function startTogetherCard(blocks: ChatBlock[], toolName: string, toolCallId: string, rawInput: unknown): void {
  if (toolName !== 'work_together' || !rawInput || typeof rawInput !== 'object') return;
  const input = rawInput as Record<string, unknown>;
  let groupChat = input.way === 'group-chat';
  if (!groupChat && typeof input.document === 'string') {
    try { groupChat = JSON.parse(input.document)?.spec?.topology?.pattern === 'group-chat'; } catch { /* Unknown input is not assumed to be a debate. */ }
  }
  if (groupChat && !blocks.some(block => block.kind === 'together' && block.toolCallId === toolCallId)) {
    blocks.push({ kind: 'together', toolCallId, card: { running: true, answer: '', open: '', members: [] } });
  }
}

export function pushToolCards(blocks: ChatBlock[], rawOutput: unknown, toolName?: string, toolCallId?: string): boolean {
  const together = toolName ? togetherCardFromResult(toolName, rawOutput) : null;
  const hasTogether = together !== null;
  const index = blocks.findIndex(block => block.kind === 'together' && (toolCallId ? block.toolCallId === toolCallId : true));
  if (together && index >= 0) {
    const previous = blocks[index];
    if (previous?.kind === 'together' && previous.card.running) blocks[index] = { kind: 'together', ...(toolCallId ? { toolCallId } : {}), card: together };
  } else if (together) blocks.push({ kind: 'together', ...(toolCallId ? { toolCallId } : {}), card: together });
  else if (index >= 0 && toolCallId) blocks.splice(index, 1);
  for (const card of mcpResultDecisions(rawOutput)) {
    if (!blocks.some(block => block.kind === 'decision' && block.card.id === card.id && block.card.title === card.title)) blocks.push({ kind: 'decision', card });
  }
  for (const pdf of mcpResultPdfs(rawOutput)) {
    if (!blocks.some(block => block.kind === 'pdf' && block.href === pdf.href)) blocks.push({ kind: 'pdf', ...pdf });
  }
  // DESKTOP-HTML-ARTIFACT-WIDGET — a text/html report the tool named → the chat's HTML card (preview · beside · full screen).
  for (const html of mcpResultHtmls(rawOutput)) {
    if (!blocks.some(block => block.kind === 'html' && block.href === html.href)) blocks.push({ kind: 'html', ...html });
  }
  const jobId = creativeWidgetId(rawOutput);
  if (jobId && !blocks.some((block) => block.kind === 'creative_widget' && block.id === jobId)) {
    blocks.push({ kind: 'creative_widget', id: jobId });
  }
  const app = appCardFromToolOutput(rawOutput);
  if (app && !blocks.some((block) => block.kind === 'app_card' && block.app.id === app.id)) blocks.push({ kind: 'app_card', app });
  const myApp = myAppFromToolOutput(rawOutput);
  if (myApp && !blocks.some(block => block.kind === 'my_app' && block.id === myApp)) blocks.push({ kind: 'my_app', id: myApp });
  // COEVO-CHAT-CARD-THREE-DOORS — a computer-use result card → the chat card with its three doors (once per run).
  const output = outputCardFromToolOutput(rawOutput);
  if (output && !blocks.some((block) => block.kind === 'output_card' && block.card.ref.run === output.ref.run)) blocks.push({ kind: 'output_card', card: output });
  const text = cardTextFromToolOutput(rawOutput);
  if (!text || blocks.some((b) => b.kind === 'text' && b.text === text)) return jobId !== undefined || app !== undefined || myApp !== undefined || output !== null || hasTogether;
  blocks.push({ kind: 'text', text });
  return true;
}

function pushSheetBlocks(blocks: ChatBlock[], rawOutput: unknown): void {
  for (const sheet of mcpResultSheets(rawOutput)) {
    if (blocks.some((b) => b.kind === 'sheet' && b.name === sheet.name && b.text === sheet.text)) continue;
    blocks.push({ kind: 'sheet', ...sheet });
  }
}

/** CANVAS-CHAT-TO-CANVAS — the `author_weave` tool's draft → one Weave draft card (the same draft once); a tool error → its red line. */
export function pushWeaveDraftBlock(blocks: ChatBlock[], name: string, rawOutput: unknown): void {
  if (!isAuthorWeaveTool(name)) return;
  const draft = weaveDraftFromOutput(rawOutput);
  if (draft) { if (!blocks.some(b => b.kind === 'weave_draft' && b.draft.draftId === draft.draftId)) blocks.push({ kind: 'weave_draft', draft }); return; }
  const choice = weaveChoiceFromOutput(rawOutput);
  if (choice) {
    if (!blocks.some(b => b.kind === 'weave_card_choice' && b.choice.draftId === choice.draftId && b.choice.request === choice.request)) blocks.push({ kind: 'weave_card_choice', choice });
    return;
  }
  const error = scheduleErrorFromOutput(rawOutput);
  if (error && !blocks.some(b => b.kind === 'weave_draft_error' && b.reason === error)) blocks.push({ kind: 'weave_draft_error', reason: error });
}

/** ROOMS-BOT-TOOLS — a drawing the chat changed → its picture with Undo; the same when the chat is opened again. */
export function pushDrawingBlock(blocks: ChatBlock[], toolId: string, name: string, rawOutput: unknown): void {
  const picture = madePictureFromOutput(name, rawOutput);
  if (picture && !blocks.some((b) => b.kind === 'made_picture' && b.toolId === toolId)) blocks.push({ kind: 'made_picture', toolId, picture });
  const change = drawingChangeFromOutput(name, rawOutput);
  if (change && !blocks.some((b) => b.kind === 'drawing' && b.toolId === toolId)) blocks.push({ kind: 'drawing', toolId, change });
  const sketch = sketchFromOutput(name, rawOutput);
  if (sketch && !blocks.some((b) => b.kind === 'sketch' && b.toolId === toolId)) blocks.push({ kind: 'sketch', toolId, wish: sketch.wish });
}

/** CHAT-OPENS-EVERY-SCREEN — what the chat opened in the desktop window → one card with Close. */
function pushFeatureBlock(blocks: ChatBlock[], toolId: string, name: string, rawOutput: unknown): void {
  pushDrawingBlock(blocks, toolId, name, rawOutput);
  const card = featureCardFromOutput(name, rawOutput);
  if (card && !blocks.some((b) => b.kind === 'feature' && b.toolId === toolId)) blocks.push({ kind: 'feature', toolId, card });
}

export function pushScheduleBlock(blocks: ChatBlock[], name: string, rawOutput: unknown): void {
  if (name !== 'propose_schedule') return;
  const proposal = scheduleProposalFromOutput(rawOutput);
  if (proposal && !blocks.some(b => b.kind === 'schedule' && b.proposal.id === proposal.id)) blocks.push({ kind: 'schedule', proposal });
  if (!proposal) {
    const error = scheduleErrorFromOutput(rawOutput);
    if (error && !blocks.some(b => b.kind === 'schedule_error' && b.reason === error)) blocks.push({ kind: 'schedule_error', reason: error });
  }
}

/** DEMO-1121-WEBCHAT-CITATION (JUD must ⓐ · #38941 r2) — a tool answer's ```elanous-citation```
 *  fences become their own `kind: 'citation'` blocks (CitationBlockView renders them; fields
 *  per elanous-citation.ts, the same shapes as the block union). Same rule as pushToolCards:
 *  the pill never shows a tool's raw output text, so the fence must not reach the transcript —
 *  the citation block replaces it. Returns how many blocks were pushed (0 when none). */
export function pushCitationBlocks(blocks: ChatBlock[], rawOutput: unknown): number {
  const citations = citationBlocksFromToolOutput(rawOutput);
  let pushed = 0;
  for (const citation of citations) {
    if (blocks.some((b) => b.kind === 'citation'
      && b.quote === citation.quote && b.sourceLabel === citation.sourceLabel && b.url === citation.url)) continue;
    blocks.push({
      kind: 'citation',
      quote: citation.quote,
      sourceLabel: citation.sourceLabel,
      ...(citation.url !== undefined ? { url: citation.url } : {}),
      ...(citation.locator !== undefined ? { locator: citation.locator } : {}),
    });
    pushed += 1;
  }
  return pushed;
}

function pushTerminalRun(blocks: ChatBlock[], toolId: string, toolName: string, rawOutput: unknown): void {
  const terminal = terminalSnapshot(toolName, rawOutput);
  if (!terminal) return;
  const index = blocks.findIndex(block => block.kind === 'terminal_run' && block.toolId === toolId);
  const previous = index < 0 ? undefined : blocks[index];
  if (previous?.kind === 'terminal_run' && previous.terminal.sessionId === terminal.sessionId
    && (!terminal.runId || !previous.terminal.runId || terminal.runId === previous.terminal.runId)) {
    blocks.splice(index, 1);
    blocks.push({ kind: 'terminal_run', toolId, terminal: {
      ...previous.terminal, ...terminal, runId: terminal.runId ?? previous.terminal.runId, approval: terminal.approval,
    } });
  } else {
    if (index >= 0) blocks.splice(index, 1);
    blocks.push({ kind: 'terminal_run', toolId, terminal });
  }
}

export function pushDeployResult(blocks: ChatBlock[], toolId: string, toolName: string, rawOutput: unknown): boolean {
  const result = parseDeployResult(toolName, rawOutput);
  if (!result) return false;
  const index = blocks.findIndex((block) => block.kind === 'deploy_result' && block.toolId === toolId);
  const block: ChatBlock = { kind: 'deploy_result', toolId, result };
  if (index < 0) blocks.push(block);
  else blocks[index] = block;
  return true;
}

/**
 * Accept only an HTML resource that belongs to the already-known MCP App URI.
 * Malformed or unrelated tool content remains text/fallback output instead of
 * becoming executable frame input.
 */
export function parseMcpAppPayload(rawOutput: unknown, screenUrl: string): McpAppPayload | undefined {
  if (!rawOutput || typeof rawOutput !== 'object' || Array.isArray(rawOutput)) return undefined;
  const record = rawOutput as Record<string, unknown>;
  const content = Array.isArray(record.content) ? record.content : [];
  const resourceRecord = content
    .filter((entry): entry is Record<string, unknown> => (
      entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      && entry.type === 'resource'
    ))
    .map((entry) => entry.resource)
    .find((resource): resource is Record<string, unknown> => {
      if (resource === null || typeof resource !== 'object' || Array.isArray(resource)) return false;
      const record = resource as Record<string, unknown>;
      return (
        record.uri === screenUrl
        // ⛔📏 2026-08-21 라이브: 실제 값은 `text/html;profile=mcp-app` 이라 «정확히 일치»는
        //   영영 거짓이었다. 형식 비교는 본질(`type/subtype`)로 한다 — 그 판정은 한 집에 있다.
        && isMcpAppHtmlMime(record.mimeType)
        && typeof record.text === 'string'
      );
    });
  if (!resourceRecord) return undefined;

  const meta = resourceRecord._meta;
  const ui = meta && typeof meta === 'object' && !Array.isArray(meta)
    ? (meta as Record<string, unknown>).ui
    : undefined;
  const csp = ui && typeof ui === 'object' && !Array.isArray(ui)
    ? (ui as Record<string, unknown>).csp
    : undefined;
  const connectDomains = csp && typeof csp === 'object' && !Array.isArray(csp)
    ? (csp as Record<string, unknown>).connectDomains
    : undefined;
  const resourceDomains = csp && typeof csp === 'object' && !Array.isArray(csp)
    ? (csp as Record<string, unknown>).resourceDomains
    : undefined;
  const validConnectDomains = Array.isArray(connectDomains)
    ? connectDomains.filter((origin): origin is string => typeof origin === 'string')
    : undefined;
  const validResourceDomains = Array.isArray(resourceDomains)
    ? resourceDomains.filter((origin): origin is string => typeof origin === 'string')
    : undefined;

  return {
    html: resourceRecord.text as string,
    ...(validConnectDomains ? { connectDomains: validConnectDomains } : {}),
    ...(validResourceDomains ? { resourceDomains: validResourceDomains } : {}),
  };
}

export interface RunTurnResult {
  message: ChatMessage;
  newSessionId?: string;
  /** The message did not go: the service holds it since a Stop (its id), a held one was sent or removed
   *  elsewhere («gone»), or the service could not write its list and this page holds it («page»). */
  held?: string;
}

/** Phase B-1 / B-2 / B-3 (PWA chat streaming · 2026-05-06) — SSE fallback
 *  via `/v1/prompt/stream`; forwards events to caller hooks and returns
 *  the final `RunTurnResult`.
 *
 *  Phase B-3 — also collects `tool-call` / `tool-result` events.
 *  `tool-call` pushes a tool_use block with status:'running'; the
 *  matching `tool-result` (same id) flips it to done/error + attaches
 *  the summary line. ChatLayout shows these as pills so the user can
 *  see the agent's tool loop in real time. `handlers.signal` is
 *  forwarded to fetch — on abort the daemon's SSE handler detects the
 *  client disconnect and aborts the per-turn controller (server-side).
 */
export interface RunChatTurnStreamingHandlers {
  /** The project captured when the conversation began; undefined reads the current page. */
  projectId?: string | null;
  /** Fires each text-delta event with the cumulative assistant text.
   *  ChatLayout uses this to update a placeholder assistant message
   *  in place so the user sees tokens stream. */
  onPartial?: (full: string, segmentStart?: number) => void;
  /** Phase B-2/B-3 — fires after every block-list mutation (text
   *  growth · image append · tool_use push or status flip). Caller
   *  should re-render the placeholder with the supplied snapshot.
   *  The list is freshly cloned on each call so consumers can store
   *  the reference directly. */
  onPartialBlocks?: (blocks: ChatBlock[]) => void;
  /** Receives the daemon's terminal SSE error payload before the
   *  streaming promise rejects with its message. */
  onError?: (info: { error: string; message?: string; holder?: string }) => void;
  /** Optional fetch-level abort signal — forwarded to `promptStream`.
   *  When fired (Stop button / Esc / navigation) the daemon SSE
   *  stream cancel callback aborts the in-flight LLM turn server-side. */
  signal?: AbortSignal;
  /** P-3 §6.9 (2026-05-07) — multi-part user content. When present and
   *  non-empty, forwarded to the daemon as `userContent` so image /
   *  resource blocks reach the LLM intact. Composer Q1=B convention:
   *  text first, image blocks after. `userText` still travels in the
   *  request body so the daemon's legacy `submit.text` label stays
   *  populated. */
  userContent?: PromptUserContentBlock[];
  /** M6 PR 2 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) —
   *  opt-in debug-tap. Propagates to `promptStream` so the request
   *  URL gains `?debug-tap=on` and daemon's debug-bridge activates. */
  debugTap?: boolean;
  /** The id of this message, when it was tried before or may be tried again. */
  messageId?: string;
  /** The service has taken the message. */
  onAccepted?: (sessionId: string) => void;
  stopToken?: string;
}

export async function runChatTurnStreaming(
  userText: string,
  ctx: ChatRuntimeContext,
  handlers: RunChatTurnStreamingHandlers = {},
): Promise<RunTurnResult> {
  const turnStartedAt = Date.now();
  debugLog('webterm.chat.runturn.stream.start', {
    sessionId: ctx.sessionId,
    provider: ctx.provider,
    len: userText.length,
    contentBlocks: handlers.userContent?.length ?? 0,
  });
  // Phase B-2/B-3 — accumulate blocks alongside the running text.
  // Text block lives at index 0 (created lazily on first delta);
  // images and tool_use pills append in arrival order. tool_use
  // blocks are mutated in place when the matching `tool-result`
  // event lands (status flip from running → done/error). The final
  // ChatMessage exposes `.blocks` whenever at least one non-text
  // block (image OR tool_use) arrived — otherwise legacy `.text`
  // keeps existing renderers untouched.
  const blocks: ChatBlock[] = [];
  let textIdx = -1;
  let imageCount = 0;
  let toolCount = 0;
  let mcpAppCount = 0;
  let feedbackCount = 0;
  let sourceUsage: SourceUsage = { firecrawl: 0, grok: 0, market: 0 };
  const countedSourceResults = new Set<string>();
  // DEMO-1121-WEBCHAT-CITATION — 이 경로에서 만든 인용 블록 수(⛔📏 17차: 세면 내보낸다).
  let citationCount = 0;
  const snapshot = (): ChatBlock[] => blocks.map((b) => ({ ...b }));
  /** ⛔⭐⭐⭐ **끝 관측을 «한 자리»에서만 낸다 — 성공이든 실패든.**
   *
   *  📏 2026-08-22 실측(19차 `[F]` · 라이브): 데몬을 재시작한 뒤 탭의 WebSocket 이 죽어 있었고,
   *  턴을 보내니 화면엔 `error: socket closed: 1006` 이 떴는데 ***로그엔 `…stream.start` 만 남고
   *  끝이 «한 줄도» 없었다.*** ⇒ `elanous logs` 로는 「그 턴이 어떻게 됐나」를 물을 자리가 없다.
   *  🔑 ***시작만 내고 실패한 끝을 안 내면, 관측에는 「영원히 도는 턴」으로 남는다.***
   *  ⛔ 그래서 실패 갈래에도 같은 이벤트를 낸다 — 이름을 갈면 조회가 갈린다. */
  const emitEnd = (outcome: {
    stopReason: string | undefined;
    sessionId?: string | undefined;
    error?: string;
  }): void => {
    debugLog('webterm.chat.runturn.stream.end', {
      stopReason: outcome.stopReason,
      sessionId: outcome.sessionId,
      // ⭐ 실패했을 때만 «이유»를 싣는다 — 성공 payload 에 `error: undefined` 를 넣지 않는다.
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      images: imageCount,
      tools: toolCount,
      // ⛔📏 17차 `[F]`: 이 줄이 «없었다» — 이 경로는 `mcpAppCount` 를 «세면서» 안 내보냈다.
      //   ⇒ 대표 위젯 축에서 가장 알고 싶은 값이 세 경로 중 이 경로에서만 보이지 않았다.
      mcpApps: mcpAppCount,
      feedback: feedbackCount,
      citations: citationCount,
    });
  };
  const personaId = ctx.personaId ?? chatPersonaId(ctx.sessionId);
  const persona = await chatPersonaIdentity(ctx.sessionId, ctx.client, ctx.personaId);
  const projectId = handlers.projectId === undefined ? chatProjectId() : handlers.projectId;
  const res = await ctx.client.promptStream(
    {
      sessionId: ctx.sessionId || undefined,
      userText,
      ...(handlers.userContent && handlers.userContent.length > 0
        ? { userContent: handlers.userContent }
        : {}),
      provider: ctx.provider || undefined,
      ...(personaId ? { personaId } : {}),
      // CHAT-PICKS-A-BOT «기억 없이» — the per-conversation switch travels on
      // the turn request; the daemon then loads no bot note and writes none.
      // Guarded like chatPersonaId above: a bare `localStorage` read throws
      // ReferenceError in non-DOM callers of this runtime (gate r1 focused RED).
      ...((typeof localStorage !== 'undefined' && chatPersonaMemoryless(ctx.sessionId, localStorage))
        ? { pwaMemoryless: true }
        : {}),
      ...(projectId ? { projectId } : {}),
      // CHAT-DRAWS-ON-THE-SECOND-ROAD — the same page draws here as on the first road (`_meta.elanous.chatWidgets`).
      chatWidgets: true,
      ...(phoneWidthNow() ? { chatPhone: true } : {}),
      ...(ctx.ephemeral === true ? { ephemeral: true } : {}),
      ...(handlers.messageId ? { messageId: handlers.messageId } : {}),
      ...(handlers.stopToken ? { stopToken: handlers.stopToken } : {}),
    },
    {
      onTurnBegin: ({ sessionId }) => handlers.onAccepted?.(sessionId),
      onError: handlers.onError,
      onTextDelta: ({ full }) => {
        if (textIdx === -1) {
          textIdx = blocks.length;
          blocks.push({ kind: 'text', text: full });
        } else {
          blocks[textIdx] = { kind: 'text', text: full };
        }
        // MOB-1 demo P1: the SSE stream cannot tell narration from the answer (the server tags no provisional /
        // early-answer text; it arrives as plain text-delta). Segment 0 = the whole streamed text is the body, the same
        // thing the finished message renders, so early-answer lines show at once and only tool / thinking / status
        // blocks stay in the «자세히» capsule. Without it the renderer folded all streaming text into the capsule.
        handlers.onPartial?.(full, 0);
        handlers.onPartialBlocks?.(snapshot());
      },
      onImageBlock: ({ src, mediaType, alt }) => {
        imageCount += 1;
        blocks.push(
          alt !== undefined
            ? { kind: 'image', src, mediaType, alt }
            : { kind: 'image', src, mediaType },
        );
        handlers.onPartialBlocks?.(snapshot());
      },
      // M3 (PLAN-rich-dev-feedback-multi-surface · 2026-05-13) —
      // FeedbackEnvelope → block accumulator. Same merge semantics as
      // tool_use (blockId is stable across phases) so ThinkingPill /
      // StatusChip / PlanBlock pulse + finalize from one identity.
      onFeedback: (env) => {
        // HUD segments are process-wide — route them to the standalone
        // hudSegments map instead of the turn-scoped blocks list.
        if (maybeDispatchHudEnvelope(env)) return;
        const result = applyFeedbackEnvelope(blocks, env);
        if (result === 'applied') {
          feedbackCount += 1;
          handlers.onPartialBlocks?.(snapshot());
        }
      },
      onToolCall: ({ id, name, args }) => {
        toolCount += 1;
        blocks.push({
          kind: 'tool_use',
          id,
          name,
          status: 'running',
          startedAt: Date.now(),
          args,
        });
        startTogetherCard(blocks, name, id, args);
        handlers.onPartialBlocks?.(snapshot());
      },
      onToolResult: ({ id, name, ok, summary, rawOutput, resourceUri }) => {
        if (!countedSourceResults.has(id)) {
          countedSourceResults.add(id);
          sourceUsage = addSourceUsage(sourceUsage, name, ok, rawOutput);
        }
        // Find the matching running pill. If no match (rare —
        // server fired result before call, or pill list mutated),
        // synthesize a fresh done pill so the user still sees the
        // tool happened.
        const idx = blocks.findIndex(
          (b) => b.kind === 'tool_use' && b.id === id,
        );
        const { status, failure } = settled(ok, rawOutput);
        const sources = name === 'context_now' ? contextSources(rawOutput, Date.now()) : null;
        if (idx === -1) {
          // Synthesized pill counts toward the non-text gate so the
          // finalized ChatMessage still attaches `.blocks`.
          toolCount += 1;
          blocks.push({
            kind: 'tool_use',
            id,
            name,
            status,
            ...(failure ? { failure } : {}),
            startedAt: Date.now(),
            endedAt: Date.now(),
            ...(summary !== undefined ? { summary } : {}),
            ...(sources !== null ? { sources } : {}),
          });
        } else {
          const prev = blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>;
          const browser = browserFactsOf(prev.name, rawOutput);
          const updated = {
            ...prev,
            status,
            ...(failure ? { failure } : {}),
            endedAt: Date.now(),
            ...(summary !== undefined ? { summary } : {}),
            ...(sources !== null ? { sources } : {}),
            ...(browser ? { browser } : {}),
          };
          if (sources === null) delete updated.sources;
          blocks[idx] = updated;
        }
        pushToolCards(blocks, rawOutput, name, id);
        citationCount += pushCitationBlocks(blocks, rawOutput);
        pushSheetBlocks(blocks, rawOutput);
        pushScheduleBlock(blocks, name, rawOutput);
      pushFeatureBlock(blocks, id, name, rawOutput);
        pushWeaveDraftBlock(blocks, name, rawOutput);
        pushDeployResult(blocks, id, name, rawOutput);
        pushTerminalRun(blocks, id, name, rawOutput);
        if (typeof resourceUri === 'string' && resourceUri.trim().length > 0) {
          mcpAppCount += 1;
          const payload = parseMcpAppPayload(rawOutput, resourceUri);
          blocks.push({
            kind: 'mcp_app',
            toolId: id,
            toolName: name,
            screenUrl: resourceUri,
            ...(rawOutput !== undefined ? { toolResult: rawOutput } : {}),
            ...(payload ? payload : {}),
            ...(summary !== undefined ? { fallbackText: summary } : {}),
          });
        }
        handlers.onPartialBlocks?.(snapshot());
      },
      ...(handlers.signal ? { signal: handlers.signal } : {}),
      ...(handlers.debugTap === true ? { debugTap: true } : {}),
    },
    // ⛔⭐ `.catch` 로 잡는다 — 본문 110줄을 `try {}` 로 감싸 «들여쓰기만» 바꾸는 diff 를 피한다.
    //   ⚠️ 되던지므로(`throw`) 호출자 계약은 불변이다 — 관측 한 줄만 «더» 나갈 뿐이다.
  ).catch((err: unknown) => {
    // CHAT-PICKS-A-BOT C4 — the chosen bot cannot be called: surface the
    // reason and the «엘라누스에게 묻기» fallback instead of a bare error bubble.
    const botUnavailableReason = personaId ? chatBotUnavailableReason(err) : null;
    emitEnd({
      stopReason: botUnavailableReason !== null ? 'bot-unavailable'
        : handlers.signal?.aborted === true ? 'aborted' : 'error',
      error: botUnavailableReason !== null
        ? botUnavailableReason
        : err instanceof Error ? err.message : String(err),
    });
    if (botUnavailableReason !== null) {
      const notice: PromptResponse = {
        sessionId: ctx.sessionId || '',
        text: `이 봇을 부르지 못했습니다 — ${botUnavailableReason}. «엘라누스에게 묻기»로 이 봇 없이 계속할 수 있습니다. (고른 봇 빼기: /persona -)`,
        stopReason: 'bot-unavailable',
      };
      return notice;
    }
    throw err;
  });
  emitEnd({ stopReason: res.stopReason, sessionId: res.sessionId });
  const internalSourceUsage = readSourceUsage(res.sourceUsage);
  if (internalSourceUsage) sourceUsage = mergeSourceUsage(sourceUsage, internalSourceUsage);
  // Reconcile: ensure the final text block matches `res.text` (the
  // server's authoritative copy) so a missed-tail delta doesn't
  // truncate the bubble. If the daemon never emitted text-delta
  // (rare — text-only turn aborted before tokens) we still surface
  // the final text via legacy `.text`.
  if (textIdx !== -1 && res.text) {
    blocks[textIdx] = { kind: 'text', text: res.text };
  }
  const hasNonTextBlock = imageCount > 0 || toolCount > 0 || mcpAppCount > 0 || feedbackCount > 0;
  const message: ChatMessage = {
    id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'assistant',
    text: res.text ?? '',
    ...(isIncompleteChatStopReason(res.stopReason) ? { incomplete: true } : {}),
    timestamp: Date.now(),
    turnStartedAt,
    meta: { provider: ctx.provider, stopReason: res.stopReason },
    ...(persona ? { persona } : {}),
    ...(hasSourceUsage(sourceUsage) && !isIncompleteChatStopReason(res.stopReason) ? { sourceUsage } : {}),
    ...(hasNonTextBlock ? { blocks: res.stopReason === 'aborted' || res.stopReason === 'cancelled' ? stopTogetherCards(snapshot()) : snapshot() } : {}),
  };
  return {
    message,
    newSessionId: res.sessionId !== ctx.sessionId ? res.sessionId : undefined,
    ...(res.already === true ? { held: 'gone' } : {}),
  };
}

export function newUserMessage(text: string, terminalId?: string): ChatMessage {
  return {
    id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'user',
    text,
    timestamp: Date.now(),
    ...(terminalId ? { terminalId } : {}),
  };
}

export function newMetaMessage(text: string, terminalId?: string): ChatMessage {
  return {
    id: `meta-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'meta',
    text,
    timestamp: Date.now(),
    ...(terminalId ? { terminalId } : {}),
  };
}

/** Phase B-4 follow-up (PWA chat streaming · 2026-05-06) — observer
 *  callbacks for `runChatTurnObserver`. Mirrors the placeholder
 *  semantics ChatLayout uses for its own POST turns: a `turn-begin`
 *  asks the host to push an empty assistant placeholder; subsequent
 *  events grow the bubble; `turn-end` finalizes (replaces with the
 *  authoritative ChatMessage). The host returns a placeholder id from
 *  `onPlaceholder` so the runtime can route delta updates back to
 *  the same bubble.
 *
 *  `isLocalTurnInFlight()` is the dedupe gate — when ChatLayout has
 *  its own POST mid-stream for this session, the observer events
 *  duplicate the same wire (the bus fans out POST events too). The
 *  host returns `true` and the runtime drops the event so the local
 *  POST handler stays the sole owner of that turn's bubble.
 */
export interface ChatObserverHandlers {
  /** Called on `turn-begin`. Host inserts a fresh assistant
   *  placeholder ChatMessage and returns its id; the runtime stores
   *  the id and routes subsequent deltas back via the other hooks.
   *  Return `null` to skip the turn entirely (e.g., the runtime's
   *  built-in dedupe check is enough but the host has its own veto). */
  onPlaceholder: (info: { sessionId: string }) => string | null;
  /** Called on each `text-delta` / `image-block` / `tool-call` /
   *  `tool-result` after the placeholder is allocated. `blocks` is
   *  the full snapshot the host should render. */
  onPartialBlocks: (placeholderId: string, blocks: ChatBlock[]) => void;
  /** Called on `turn-end`. `finalMessage` is the authoritative bubble
   *  the host should swap into the placeholder slot. */
  onFinalize: (placeholderId: string, finalMessage: ChatMessage) => void;
  /** Called on terminal `error` event for the current remote turn.
   *  Host typically tags the placeholder with stopReason='error' or
   *  drops it. */
  onError?: (placeholderId: string, info: { error: string; message?: string; /** The kind of the failure (src/acp/turn-failure-words.ts). */ failure?: unknown }) => void;
  /** A new turn began before this placeholder received turn-end. */
  onInterrupted?: (placeholderId: string) => void;
  /** Dedupe gate — when the host has a local POST in flight for this
   *  session, return `true` and the observer drops the duplicate
   *  events. Default `false` (no dedupe) lets every event through. */
  isLocalTurnInFlight?: () => boolean;
  /** CHAT-ANSWER-STANDS-ONCE — does this page already have the whole answer to this message of its own? A short answer can be over on the line
   *  that asked before this second line tells of its beginning; the question above then says «no», and the answer stood there twice. */
  isAnsweredHere?: (messageId: string) => boolean;
  /** Provider tag for the synthesized placeholder ChatMessage.meta. */
  provider?: string;
}

/** Phase B-4 follow-up — long-lived observer for chat events on the
 *  current session. Translates the SSE wire (turn-begin / text-delta
 *  / image-block / tool-call / tool-result / turn-end) into the
 *  same placeholder + block lifecycle that ChatLayout uses for its
 *  local POST turns. Returns a disposer that ends the subscription.
 *
 *  A "remote turn" is the span between turn-begin and turn-end. The
 *  runtime owns one in-flight remote turn at a time per
 *  subscription; concurrent turns for the same session are rare in
 *  practice (LLM session is serial) and a second turn-begin
 *  finalizes the prior placeholder with whatever blocks accumulated.
 */
export function runChatTurnObserver(
  client: DaemonClient,
  sessionId: string,
  handlers: ChatObserverHandlers,
): () => void {
  // Per-remote-turn state. Reset on each turn-begin.
  let placeholderId: string | null = null;
  const blocks: ChatBlock[] = [];
  let textIdx = -1;
  let finalTextStart = 0;
  let imageCount = 0;
  let toolCount = 0;
  let mcpAppCount = 0;
  let feedbackCount = 0;
  let dropCurrentTurn = false;

  const resetTurn = (): void => {
    placeholderId = null;
    blocks.length = 0;
    textIdx = -1;
    finalTextStart = 0;
    imageCount = 0;
    toolCount = 0;
    mcpAppCount = 0;
    feedbackCount = 0;
    dropCurrentTurn = false;
  };

  const snapshot = (): ChatBlock[] => blocks.map((b) => ({ ...b }));

  return client.subscribeChatEvents(sessionId, {
    onTurnBegin: (info) => {
      // If a previous remote turn never received turn-end (rare —
      // disconnect mid-stream), wipe its in-flight state before
      // starting the new turn so blocks don't carry over.
      if (placeholderId !== null && !dropCurrentTurn) handlers.onInterrupted?.(placeholderId);
      resetTurn();
      // Dedupe — local POST owns this turn's bubble.
      if (handlers.isLocalTurnInFlight?.() || (typeof info.messageId === 'string' && handlers.isAnsweredHere?.(info.messageId))) {
        dropCurrentTurn = true;
        return;
      }
      const id = handlers.onPlaceholder({ sessionId: info.sessionId });
      if (id === null) {
        dropCurrentTurn = true;
        return;
      }
      placeholderId = id;
    },
    onTextDelta: ({ full }) => {
      if (dropCurrentTurn || placeholderId === null) return;
      if (textIdx === -1) {
        textIdx = blocks.length;
        blocks.push({ kind: 'text', text: full });
      } else {
        blocks[textIdx] = { kind: 'text', text: full };
      }
      handlers.onPartialBlocks(placeholderId, snapshot());
    },
    onImageBlock: ({ src, mediaType, alt }) => {
      if (dropCurrentTurn || placeholderId === null) return;
      imageCount += 1;
      blocks.push(
        alt !== undefined
          ? { kind: 'image', src, mediaType, alt }
          : { kind: 'image', src, mediaType },
      );
      handlers.onPartialBlocks(placeholderId, snapshot());
    },
    // M3 — same accumulator as the self-turn path so multi-tab
    // observers see the identical block lifecycle for thinking /
    // status / plan envelopes.
    onFeedback: (env) => {
      // HUD segments are process-wide — bypass the per-turn drop guard
      // so multi-tab observers stay in sync even when a turn aborted.
      if (maybeDispatchHudEnvelope(env)) return;
      if (dropCurrentTurn || placeholderId === null) return;
      const result = applyFeedbackEnvelope(blocks, env);
      if (result === 'applied') {
        feedbackCount += 1;
        handlers.onPartialBlocks(placeholderId, snapshot());
      }
    },
    onToolCall: ({ id, name, args }) => {
      if (dropCurrentTurn || placeholderId === null) return;
      finalTextStart = textIdx === -1 ? 0 : (blocks[textIdx] as Extract<ChatBlock, { kind: 'text' }>).text.length;
      toolCount += 1;
      blocks.push({ kind: 'tool_use', id, name, status: 'running', startedAt: Date.now(), args });
      startTogetherCard(blocks, name, id, args);
      handlers.onPartialBlocks(placeholderId, snapshot());
    },
    onToolResult: ({ id, name, ok, summary, rawOutput, resourceUri }) => {
      if (dropCurrentTurn || placeholderId === null) return;
      const idx = blocks.findIndex(
        (b) => b.kind === 'tool_use' && b.id === id,
      );
      const { status, failure } = settled(ok, rawOutput);
      const sources = name === 'context_now' ? contextSources(rawOutput, Date.now()) : null;
      const browser = browserFactsOf(name, rawOutput);
      if (idx === -1) {
        finalTextStart = textIdx === -1 ? 0 : (blocks[textIdx] as Extract<ChatBlock, { kind: 'text' }>).text.length;
        toolCount += 1;
        blocks.push({
          kind: 'tool_use',
          id,
          name,
          status,
          ...(failure ? { failure } : {}),
          startedAt: Date.now(),
          endedAt: Date.now(),
          ...(summary !== undefined ? { summary } : {}),
          ...(sources !== null ? { sources } : {}),
          ...(browser ? { browser } : {}),
        });
      } else {
        const prev = blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>;
        const updated = {
          ...prev,
          status,
          ...(failure ? { failure } : {}),
          endedAt: Date.now(),
          ...(summary !== undefined ? { summary } : {}),
          ...(sources !== null ? { sources } : {}),
          ...(browser ? { browser } : {}),
        };
        if (sources === null) delete updated.sources;
        blocks[idx] = updated;
      }
      pushToolCards(blocks, rawOutput, name, id);
      pushCitationBlocks(blocks, rawOutput);
      pushSheetBlocks(blocks, rawOutput);
      pushScheduleBlock(blocks, name, rawOutput);
      pushFeatureBlock(blocks, id, name, rawOutput);
      pushWeaveDraftBlock(blocks, name, rawOutput);
      pushDeployResult(blocks, id, name, rawOutput);
      pushTerminalRun(blocks, id, name, rawOutput);
      if (typeof resourceUri === 'string' && resourceUri.trim().length > 0) {
        mcpAppCount += 1;
        const payload = parseMcpAppPayload(rawOutput, resourceUri);
        blocks.push({
          kind: 'mcp_app',
          toolId: id,
          toolName: name,
          screenUrl: resourceUri,
          // ⛔⭐⭐⭐ 📏 2026-08-22 라이브(16차 `[F]`): ***이 한 줄이 «없어서» 위젯이 영영 비어 있었다.***
          //   같은 블록을 만드는 자리가 «둘»인데(`runChatTurnStreaming` ⊕ 여기),
          //   결과를 싣는 것은 저쪽뿐이었다 — 그리고 PWA 채팅이 실제로 쓰는 것은 «이쪽»이다.
          //   ⇒ 위젯은 규범대로 악수를 걸고, 브리지는 응답까지 했는데, ***밀 것이 없었다.***
          //   📋 그것을 말해 준 것이 이 PR 이 심은 관측이다:
          //     `mcp-app.bridge.attach {"hasTool":true,"hasToolResult":false,"skipped":"no-tool-result"}`
          //   ⛔ 이 저장소가 이름 붙인 「배선」 형태의 네 번째 재판이다(15차 §2 ②는 셋을 잡았다).
          ...(rawOutput !== undefined ? { toolResult: rawOutput } : {}),
          ...(payload ? payload : {}),
          ...(summary !== undefined ? { fallbackText: summary } : {}),
        });
      }
      handlers.onPartialBlocks(placeholderId, snapshot());
    },
    onTurnEnd: (res) => {
      if (dropCurrentTurn || placeholderId === null) {
        // ⛔⭐📏 17차 `[F]`: 이 갈래는 «조용히» 버려지고 있었다.
        //   다른 탭의 턴이 화면에 «안 그려졌을» 때 그 이유를 물을 자리가 없었다.
        //   ⇒ 「버렸다」와 「왜」를 남긴다. 세지 «않은» 것은 넣지 않는다 —
        //     블록을 누적하지 않은 갈래라 0 을 내면 「측정 불가」가 「없다」로 둔갑한다.
        debugLog('webterm.chat.runturn.observer.end', {
          sessionId,
          stopReason: res.stopReason,
          dropped: true,
          reason: dropCurrentTurn ? 'dropped-turn' : 'no-placeholder',
        });
        resetTurn();
        return;
      }
      const streamedText = textIdx === -1 ? '' : (blocks[textIdx] as Extract<ChatBlock, { kind: 'text' }>).text;
      // A rewritten server answer may coincidentally begin with a progress word.
      // Require observed post-tool prose, then allow an unstreamed tail at turn-end.
      const finalStart = streamedText.length > finalTextStart && res.text?.startsWith(streamedText) ? finalTextStart : 0;
      if (textIdx !== -1 && res.text) {
        blocks[textIdx] = { kind: 'text', text: res.text };
      }
      const hasNonTextBlock = imageCount > 0 || toolCount > 0 || mcpAppCount > 0 || feedbackCount > 0;
      // ⛔⭐📏 17차 `[F]`: 이 경로에는 ***끝 관측이 통째로 없었다.***
      //   나머지 둘(`stream.end` · `acp.end`)은 내고 있었다 — ***셋 중 하나만 빠졌다.***
      //   🔑 16차 §2d 가 「블록을 만드는 자리 셋 중 둘만 결과를 실었다」를 찾았는데,
      //     ***같은 부류가 「관측」 축에서 반복되고 있었다*** — 그리고 관측 결손은
      //     사용자 눈에 안 보이므로 «아무도 못 본다».
      debugLog('webterm.chat.runturn.observer.end', {
        sessionId,
        stopReason: res.stopReason,
        dropped: false,
        images: imageCount,
        tools: toolCount,
        mcpApps: mcpAppCount,
        feedback: feedbackCount,
      });
      const finalMessage: ChatMessage = {
        id: `m-obs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        text: res.text ?? '',
        finalTextStart: finalStart,
        ...(isIncompleteChatStopReason(res.stopReason) ? { incomplete: true } : {}),
        timestamp: Date.now(),
        meta: {
          ...(handlers.provider ? { provider: handlers.provider } : {}),
          stopReason: res.stopReason,
        },
        ...(hasNonTextBlock ? { blocks: res.stopReason === 'aborted' || res.stopReason === 'cancelled' ? stopTogetherCards(snapshot()) : snapshot() } : {}),
      };
      handlers.onFinalize(placeholderId, finalMessage);
      resetTurn();
    },
    onError: (info) => {
      if (placeholderId !== null && handlers.onError) {
        handlers.onError(placeholderId, info);
      }
      resetTurn();
    },
  });
}

/** CV-1b (PLAN-pwa-webterm-voice-control v1.2 §5 · 2026-05-07) — chat client's
 *  self-turn ACP path. Replaces the legacy SSE `/v1/prompt/stream` route for
 *  chat's own POST: caller mounts a short-lived listener on the long-lived
 *  ACP connection, fires `session/prompt` RPC, accumulates `session/update`
 *  chunks into a block list, returns a `RunTurnResult` with the same shape
 *  as `runChatTurnStreaming` so the call-site swap stays minimal.
 *
 *  Why a short-lived listener (and not the long-lived
 *  `runAcpForeignTurnObserver` already mounted by ChatLayout)? Isolation —
 *  the foreign-turn observer drops self chunks via `isLocalTurnInFlight`
 *  (CV-1a Q1=A1 dedup), and this function owns the self-turn placeholder
 *  lifecycle (callbacks fire onPartial/onPartialBlocks; final ChatMessage
 *  reconciles from accumulated text). Both listeners coexist on the same
 *  WebSocket; dedup keeps them mutually exclusive.
 *
 *  Abort path — `handlers.signal` triggers an ACP `session/cancel`
 *  notification; daemon-side `acpServerBeginPrompt` flips the session's
 *  aborted flag and the in-flight `runTurn` short-circuits. The caller's
 *  Stop button / Esc shortcut both wire here. */
export interface RunChatTurnAcpHandlers {
  signal?: AbortSignal;
  /** Open a replacement transport for the same session after a lost socket. */
  /** `receive` is this turn's own ear: who opens the next line puts it on at once, so the part written meanwhile is not missed. */
  reconnect?: (receive: (frame: AcpFrame) => void) => Promise<AcpConnection>;
  /** Cumulative assistant text per delta (chat REST `onPartial` mirror). `segmentStart`: where the text after the
   *  last tool call begins — the part a reader is watching being written (WEB-CHAT-ONE-SESSION-STABLE stream). */
  onPartial?: (full: string, segmentStart?: number) => void;
  /** Block-list snapshot after every text-delta / image / tool_use event. */
  onPartialBlocks?: (blocks: ChatBlock[]) => void;
  /** P-3 §6.9 multi-part user content (image / resource_link blocks). When
   *  present, replaces the default `[{type:'text', text: userText}]`. */
  userContent?: PromptUserContentBlock[];
  /** Opt-in debug envelope (`_meta.elanous.debugTap`) — ACP twin of `?debug-tap=on`; the daemon still requires an operator. */
  debugTap?: boolean;
  /** What the person typed, without attached notes. The desktop app tells the daemon how long it is: their words, not a page's. */
  typedText?: string;
  /** When the person pressed send. After a stop of the hands only a message from after it lets them go on (src/browser-shared/hand-hold.ts).
   *  Left out for a message that no person has just sent. */
  typedAt?: number;
  /** STOP-KEEPS-THE-WAITING-MESSAGES — «Send» on a message that the service held: it sends that one, as it was written. */
  heldId?: string;
  /** The id of this message, when it was tried before or may be tried again. */
  messageId?: string;
  /** The message was spoken: the answer begins with a sentence or two that can be said aloud. */
  spoken?: boolean;
  /** DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT — the open cells of the view that sends this turn (Terminal mode only). */
  conductor?: ConductorTurnMeta | null;
  /** SHARE-INTO-CHAT-AND-ROOM — the project of a chat that is not the one on this page (null: none). Left out: the page's own. */
  projectId?: string | null;
  /** CHAT-ONE-ANSWER-AT-A-TIME — true while this message waits for the answer another window started in the same chat. */
  onWaiting?: (waiting: boolean) => void;
}

export async function runChatTurnAcp(
  acp: AcpConnection,
  userText: string,
  ctx: ChatRuntimeContext,
  handlers: RunChatTurnAcpHandlers = {},
): Promise<RunTurnResult> {
  const sessionId = ctx.sessionId;
  if (!sessionId) {
    throw new Error('runChatTurnAcp: sessionId required (daemon handshake first)');
  }
  const personaPromise = chatPersonaIdentity(sessionId, ctx.client, ctx.personaId);
  const turnStartedAt = Date.now();
  const messageId = handlers.messageId ?? randomId();
  const blocks: ChatBlock[] = [];
  let waiting = false;
  let textIdx = -1;
  let finalTextStart = 0;
  let imageCount = 0;
  let toolCount = 0;
  let sourceUsage: SourceUsage = { firecrawl: 0, grok: 0, market: 0 };
  const countedSourceResults = new Set<string>();
  // ⭐ 스트리밍 경로와 «같은 이름»으로 센다 — 두 경로를 한 조회로 비교할 수 있어야 한다.
  let mcpAppCount = 0;
  let cumulativeText = '';
  // Stop is a one-way boundary: retain the partial answer already received and
  // ignore any late frames while the cancelled prompt is settling.
  let stopped = false;
  let cut = false;
  // ⛔⭐⭐⭐ **에이전트의 「생각」** — 대표 2026-08-22 결정(*"보여주시죠"*).
  //
  //  📏 17차 `[F]` 실측: 이 경로는 `session/update` 중 «셋»만 봤다
  //    (`agent_message_chunk` · `tool_call` · `tool_call_update`).
  //  ⛔ 그런데 ***ACP 규범에는 `agent_thought_chunk` 가 있고 데몬은 그것을 처리한다***
  //    (`src/acp/event-router.ts` — thought 블록을 누적한다). PWA 는 그 이름을 «어디서도» 안 봤다
  //    (전수 0건). ⇒ 그리고 16차 §2d 가 못 박았듯 ***`ChatLayout` 은 데몬이 있으면 이 길을 탄다***
  //    = 평소 쓰는 길에서 생각·계획이 통째로 사라지고 있었다.
  //
  //  ⭐ 누적 규칙은 **데몬과 «대칭»**으로 맞춘다(`event-router.ts` 의 flush 로직):
  //    ⓐ thought 청크가 오면 한 블록에 누적한다(여러 블록으로 쪼개지 않는다).
  //    ⓑ ***어시스턴트 «본문»이 시작되면 그 생각은 닫힌다***(`done: true` → 렌더러가 ✓ 로 바꾼다).
  //    ⛔ 그 반대(생각이 본문을 닫는다)는 «하지 않는다» — 본문은 턴 끝에 확정된다.
  let thoughtIdx = -1;
  let cumulativeThought = '';
  let thoughtCount = 0;
  let appliedFeedbackEnvelopeCount = 0;
  /** ⭐ 「생각 채널로 왔지만 생각이 아닌 것」의 수 — 아래 봉투 주석이 이유의 canonical.
   *  ⛔ 세면 «반드시» 내보낸다(자 `turn-end-observation` 이 강제한다). */
  let feedbackEnvelopeChunks = 0;
  /** H-1 — terminal envelopes dropped from the thought channel · thought chunks cut by the cap. Both emitted at the end. */
  let termEnvelopeChunks = 0;
  let thoughtTruncatedChunks = 0;
  let thoughtCut = false;
  /** ⛔ 어시스턴트 본문이 시작되면 진행 중인 생각을 «닫는다». 없으면 no-op.
   *  @returns 이번 호출이 «실제로» 닫았으면 true — 화면 갱신이 필요한지 부르는 쪽이 안다. */
  const closeActiveThought = (): boolean => {
    if (thoughtIdx === -1) return false;
    const prev = blocks[thoughtIdx] as Extract<ChatBlock, { kind: 'agent_thinking' }>;
    if (prev.done) return false;
    blocks[thoughtIdx] = { ...prev, done: true };
    return true;
  };
  const snapshot = (): ChatBlock[] => blocks.map((b) => ({ ...b }));

  const receive = (frame: AcpFrame) => {
    if (stopped) return;
    const params = frame.params as AcpSessionUpdateParams | undefined;
    if (!params || params.sessionId !== sessionId) return;
    const update = params.update;
    if (!update) return;

    // CHAT-ONE-ANSWER-AT-A-TIME — what arrives before «started» belongs to the answer another window asked for.
    const order = update._meta?.elanousTurn?.phase;
    if (order === 'end' && update._meta?.elanousTurn?.messageId === messageId && typeof update._meta.elanousTurn.text === 'string') {
      cumulativeText = update._meta.elanousTurn.text;
      handlers.onPartial?.(cumulativeText, 0);
    }
    if (order === 'waiting') {
      waiting = true;
      blocks.length = 0;
      textIdx = -1;
      finalTextStart = 0;
      imageCount = 0;
      toolCount = 0;
      mcpAppCount = 0;
      cumulativeText = '';
      thoughtIdx = -1;
      cumulativeThought = '';
      handlers.onPartialBlocks?.([]);
    } else if (order === 'started') waiting = false;
    if (order === 'waiting' || order === 'started') { handlers.onWaiting?.(waiting); return; }
    if (waiting) return;
    // The line was lost and is back while the answer is still written: everything of it so far comes in one piece.
    if (order === 'begin' && cut) {
      const soFar = update._meta?.elanousTurn?.text;
      if (typeof soFar !== 'string' || soFar.length < cumulativeText.length) return;
      cumulativeText = soFar;
      if (textIdx >= 0) blocks[textIdx] = { kind: 'text', text: soFar };
      if (soFar) { handlers.onPartial?.(soFar, finalTextStart); handlers.onPartialBlocks?.(snapshot()); }
      return;
    }

    const internalUsage = readSourceUsage(update._meta?.elanousSourceUsage);
    if (internalUsage) sourceUsage = mergeSourceUsage(sourceUsage, internalUsage);

    if (update.sessionUpdate === 'agent_message_chunk') {
      const content = update.content;
      const replace = update._meta?.elanous?.textOperation === 'replace';
      if (
        content?.type === 'text'
        && typeof content.text === 'string'
        && (replace || content.text.length > 0)
      ) {
        if (replace) {
          cumulativeText = content.text;
          finalTextStart = 0;
        } else {
          cumulativeText += content.text;
        }
        if (textIdx === -1) {
          // ⛔⭐ 본문이 «시작되는» 순간 진행 중인 생각을 닫는다(데몬 flush 로직과 대칭).
          closeActiveThought();
          textIdx = blocks.length;
          blocks.push({ kind: 'text', text: cumulativeText });
        } else {
          blocks[textIdx] = { kind: 'text', text: cumulativeText };
        }
        handlers.onPartial?.(cumulativeText, finalTextStart);
        handlers.onPartialBlocks?.(snapshot());
      } else if (
        content?.type === 'image'
        && typeof content.data === 'string'
        && typeof content.mimeType === 'string'
      ) {
        imageCount += 1;
        const imgBlock: Extract<ChatBlock, { kind: 'image' }> = {
          kind: 'image',
          src: content.data,
          mediaType: content.mimeType,
        };
        if (typeof content.uri === 'string') imgBlock.alt = content.uri;
        // ⛔⭐⭐ **이미지도 「본문의 시작」이다** — 무인 리뷰 must-fix(사후 리뷰 · PR #11308):
        //   *"이미지 분기는 `closeActiveThought()` 를 호출하지 않아, 생각 뒤에 «이미지 본문만»
        //   오는 턴에서는 완료될 때까지 `done=false` 가 유지된다."*
        //   🔑 「본문이 시작되면 생각을 닫는다」는 규칙은 ***텍스트에만* 걸린 규칙이 아니다.**
        closeActiveThought();
        blocks.push(imgBlock);
        handlers.onPartialBlocks?.(snapshot());
      }
    } else if (update.sessionUpdate === 'agent_thought_chunk') {
      // ⛔⭐⭐⭐ 대표 2026-08-22 결정으로 «신설». 위 `thoughtIdx` 주석이 이유와 규칙의 canonical.
      const content = update.content;
      if (content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0) {
        // ⛔⭐⭐⭐ **이 채널에는 「생각」만 오는 게 아니다** — 📏 라이브 실측(2026-08-22):
        //   `src/acp/elanous-extensions.ts` 가 ***FeedbackEnvelope 을 `agent_thought_chunk` text
        //   「위에」 싣는다***(ACP SDK 가 커스텀 sessionUpdate 를 거부해서 그렇게 했다).
        //   ⇒ 그래서 이 배선을 켠 «첫 라이브»에서 화면에 ***`<<elanous-feedback-end …>>` 원시 마커가
        //     그대로 샜다*** — 내가 낸 회귀다(켜기 전엔 이 채널을 통째로 무시했으니 안 보였다).
        //   🔑 ⇒ 봉투는 «생각이 아니다». 여기서 그리지 않는다.
        if (content.text.startsWith('[elanous/ui/usage] ')) return;
        const feedbackEnvelope = parseElanousFeedbackEnvelope(content.text);
        if (feedbackEnvelope) {
          if (!maybeDispatchHudEnvelope(feedbackEnvelope.payload)) {
            const result = applyFeedbackEnvelope(blocks, feedbackEnvelope.payload);
            if (result === 'applied') {
              appliedFeedbackEnvelopeCount += 1;
              handlers.onPartialBlocks?.(snapshot());
            }
          }
          return;
        }
        // A feedback-shaped but malformed wire remains suppressed so raw
        // markers cannot leak into the thought renderer.
        if (FEEDBACK_ENVELOPE_HEAD.test(content.text)) {
          feedbackEnvelopeChunks += 1;
          return;
        }
        if (TERM_ENVELOPE_HEAD.test(content.text)) {
          termEnvelopeChunks += 1;
          return;
        }
        // The marker is already visible once anything was cut — later chunks are only counted.
        if (thoughtCut) {
          thoughtTruncatedChunks += 1;
          return;
        }
        const room = ACP_THOUGHT_MAX_CHARS - cumulativeThought.length;
        if (content.text.length > room) {
          // Also the exact-fill case (room 0): the first chunk that does not fit shows the marker.
          thoughtTruncatedChunks += 1;
          thoughtCut = true;
          cumulativeThought += `${content.text.slice(0, room)}\n[… thought truncated at ${ACP_THOUGHT_MAX_CHARS} chars]`;
        } else {
          cumulativeThought += content.text;
        }
        if (thoughtIdx === -1) {
          thoughtCount += 1;
          thoughtIdx = blocks.length;
          // ⚠️ `blockId` 는 상대가 «안 준다» — 이 턴 안에서만 유일하면 되므로 합성한다
          //   (라이브 병합 키로만 쓰이고 저장·라우팅에는 안 쓰인다).
          blocks.push({ kind: 'agent_thinking', blockId: `acp-thought-${sessionId}`, msg: cumulativeThought, done: false });
        } else {
          const prev = blocks[thoughtIdx] as Extract<ChatBlock, { kind: 'agent_thinking' }>;
          blocks[thoughtIdx] = { ...prev, msg: cumulativeThought };
        }
        handlers.onPartialBlocks?.(snapshot());
      }
    } else if (update.sessionUpdate === 'tool_call' && typeof update.toolCallId === 'string') {
      finalTextStart = cumulativeText.length;
      toolCount += 1;
      blocks.push({
        kind: 'tool_use',
        id: update.toolCallId,
        name: update.title ?? '',
        status: 'running',
        startedAt: Date.now(),
        ...(update.rawInput ? { args: update.rawInput } : {}),
      });
      startTogetherCard(blocks, update.title ?? '', update.toolCallId, update.rawInput);
      handlers.onPartialBlocks?.(snapshot());
    } else if (update.sessionUpdate === 'tool_call_update' && typeof update.toolCallId === 'string') {
      const idx = blocks.findIndex(
        (b) => b.kind === 'tool_use' && b.id === update.toolCallId,
      );
      const previous = idx >= 0 ? (blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>).status : 'running';
      const { status, failure } = update.status === 'completed' || update.status === 'failed'
        ? settled(update.status === 'completed', update.rawOutput) : { status: previous, failure: undefined };
      if (status !== 'running' && !countedSourceResults.has(update.toolCallId)) {
        countedSourceResults.add(update.toolCallId);
        const toolName = idx >= 0 ? (blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>).name : update.title ?? '';
        sourceUsage = addSourceUsage(sourceUsage, toolName, status === 'done', update.rawOutput);
      }
      if (idx === -1) {
        toolCount += 1;
        blocks.push({
          kind: 'tool_use',
          id: update.toolCallId,
          name: update.title ?? '',
          status,
          ...(failure ? { failure } : {}),
          startedAt: Date.now(),
          ...(status !== 'running' ? { endedAt: Date.now() } : {}),
          ...(update.title ? { summary: update.title } : {}),
        });
      } else {
        const prev = blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>;
        const browser = browserFactsOf(prev.name, update.rawOutput);
        blocks[idx] = {
          ...prev,
          status,
          ...(failure ? { failure } : {}),
          ...(status !== 'running' ? { endedAt: Date.now() } : {}),
          ...(update.title ? { summary: update.title } : {}),
          ...(browser ? { browser } : {}),
        };
      }
      // ⛔⭐⭐⭐ **위젯 블록은 «여기»에도 있어야 한다 — 이 경로가 살아 있는 길이다.**
      //
      //  📏 2026-08-21 실측으로 이 자리를 찾았다. 데몬은 위젯 주소를 «제대로» 보낸다:
      //    `acp-push-tool-result | keys=['output','structured','_meta']
      //     | uri=ui://higgsfield/generation-v2.html`
      //  ⛔ 그런데 이 처리기는 «알약만» 갱신하고 `rawOutput` 을 아예 안 봤다.
      //    스트리밍 경로엔 있는 블록 생성이 ACP 경로엔 «없었고»,
      //    `ChatLayout` 은 데몬이 있으면 ***ACP 경로를 탄다***(`useAcpPath`).
      //    ⇒ 그래서 앞의 열 조각이 전부 통과하는데도 위젯이 «영영» 안 떴다.
      //  ⛔ 「두 경로가 같은 일을 한다」고 «가정»하지 않는다 — 이 저장소에서 그 가정이 여러 번 틀렸다.
      // ⭐ 결과에 이미지가 있으면 «그려서» 보여 준다 — 링크만 남기지 않는다(대표 2026-08-21).
      if (status !== 'running' || update.rawOutput !== undefined) {
        pushToolCards(blocks, update.rawOutput, idx >= 0 ? (blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>).name : update.title ?? '', update.toolCallId);
      }
      pushCitationBlocks(blocks, update.rawOutput);
      pushDeployResult(blocks, update.toolCallId,
        idx >= 0 ? (blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>).name : update.title ?? '', update.rawOutput);
      pushTerminalRun(blocks, update.toolCallId,
        idx >= 0 ? (blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>).name : update.title ?? '', update.rawOutput);
      for (const img of mcpResultImages(update.rawOutput)) {
        if (blocks.some((b) => b.kind === 'image' && b.src === img.src)) continue;
        imageCount += 1;
        blocks.push({ kind: 'image', ...img });
      }
      // DESKTOP-CHAT-RICH-WIDGETS round 2 — values the tool read (structured `values`) show as chips over the key region.
      const toolName = idx >= 0 ? (blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>).name : update.title ?? '';
      const found = toolName.includes('desktop_browser_') ? null : foundValuesFromOutput(update.rawOutput);
      if (found && !blocks.some((b) => b.kind === 'found_values' && b.toolId === update.toolCallId)) {
        blocks.push({ kind: 'found_values', toolId: update.toolCallId, found });
      }
      // DESKTOP-CHAT-RICH-WIDGETS — a table the tool returned shows as a sheet, not a link.
      pushSheetBlocks(blocks, update.rawOutput);
      pushScheduleBlock(blocks, toolName, update.rawOutput);
      pushFeatureBlock(blocks, update.toolCallId, toolName, update.rawOutput);
      pushWeaveDraftBlock(blocks, toolName, update.rawOutput);
      for (const book of mcpResultWorkbooks(update.rawOutput)) {
        if (blocks.some((b) => b.kind === 'workbook' && b.name === book.name && b.data === book.data)) continue;
        blocks.push({ kind: 'workbook', ...book });
      }
      const acpResourceUri = mcpAppResourceUriOf(update.rawOutput);
      if (acpResourceUri) {
        mcpAppCount += 1;
        const payload = parseMcpAppPayload(update.rawOutput, acpResourceUri);
        blocks.push({
          kind: 'mcp_app',
          toolId: update.toolCallId,
          toolName: update.title ?? '',
          screenUrl: acpResourceUri,
          // ⛔⭐⭐⭐ 📏 2026-08-22 라이브(16차 `[F]`): ***이 한 줄이 없어서 위젯이 「뜨긴 하고 비어 있었다」.***
          //
          //  15차가 위 주석대로 이 경로에 블록 «생성»을 세웠고 — 그래서 위젯은 화면에 «떴다».
          //  그런데 ***결과를 싣는 것을 빠뜨렸다.*** 위젯은 규범대로 악수를 걸고(`ui/initialize`),
          //  브리지는 응답까지 했는데, **밀 것이 없어** 「Connecting…」 또는 빈 상자로 남았다.
          //  📋 추론이 아니라 «관측»이 이 자리를 가리켰다(같은 PR 이 심었다):
          //    `mcp-app.bridge.attach {"hasTool":true,"hasToolResult":false,"skipped":"no-tool-result"}`
          //  ⛔⭐ 그리고 이 자리는 «전수로 세서» 찾았다 — 그때 `kind: 'mcp_app'` 을 만드는 곳이 «셋»인데
          //    결과를 싣는 곳은 «둘»이었다. 두 곳만 보고 「고쳤다」고 했으면 또 틀렸다.
          //
          //  ⚠️📏 **그 「셋」은 늙었다 — 2026-08-22(17차 `[F]`) 실측으로 «넷»이다**
          //    (streaming · observer · ACP ⊕ **복원** `session-restore.ts`).
          //    ✅ 넷 다 결과를 싣는다(실측). ⛔ 그러나 ***이 축에는 아직 «자»가 없다*** —
          //    다섯째 자리가 생기면 또 조용히 빠진다.
          //  🩹 제안(17차): 블록을 만드는 «팩토리 하나»로 접어라. 그러면 자리가 한 집이 되고,
          //    결과가 없을 때 팩토리가 «말하게» 할 수 있다.
          //  ⛔ 수를 여기 다시 적지 말고 «그때» 세라 — ⭐ **줄 «전체»가 그것인 자리만** 센다:
          //      rg -n "^\s*kind: 'mcp_app',$" apps/pwa/src -g '!*.test.*'
          //    ⛔📏 처음엔 `$` 없이 적었더니 ***이 주석 자신이 세어져 5가 나왔다.***
          //    🔑 ***「재는 명령」을 적을 때는 그 명령이 «내 글»에 걸리지 않는지도 재야 한다.***
          ...(update.rawOutput !== undefined ? { toolResult: update.rawOutput } : {}),
          ...(payload ? payload : {}),
          ...(update.title ? { fallbackText: update.title } : {}),
        });
      }
      handlers.onPartialBlocks?.(snapshot());
    }
  };
  let current = acp;
  let off = current.on('sessionUpdate', receive);
  let replacement: AcpConnection | undefined;

  const onAbort = (): void => {
    if (stopped) return;
    stopped = true;
    // The person wrote on while the answer waited for a web page: that message goes next. A press on Stop holds everything that waits.
    const forMessage = (handlers.signal?.reason as Error | undefined)?.message === 'new-message';
    void current.send('session/cancel', { sessionId, ...(forMessage ? { _meta: { elanous: { forMessage } } } : {}) }).catch(() => {});
  };
  const signal = handlers.signal;
  if (signal) {
    if (signal.aborted) {
      off();
      throw new Error('aborted');
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  const promptBlocks: PromptUserContentBlock[] = handlers.userContent && handlers.userContent.length > 0
    ? handlers.userContent
    : [{ type: 'text', text: userText }];

  debugLog('webterm.chat.runturn.acp.start', {
    sessionId,
    provider: ctx.provider,
    len: userText.length,
    blocks: promptBlocks.length,
  });

  /** ⛔⭐⭐⭐ **끝 관측을 «한 자리»에서만 낸다 — 성공이든 실패든**(위 `runChatTurnStreaming` 과 같은 이유).
   *  📏 19차 `[F]` 라이브: 죽은 소켓 위로 턴을 보내니 `acp.start` 만 남고 끝이 «없었다». */
  const emitEnd = (outcome: { stopReason: string; error?: string }): void => {
    debugLog('webterm.chat.runturn.acp.end', {
      sessionId,
      stopReason: outcome.stopReason,
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      textLen: cumulativeText.length,
      images: imageCount,
      tools: toolCount,
      mcpApps: mcpAppCount,
      // ⭐ 대표 결정으로 신설한 축 — ⛔ 세면 «반드시» 내보낸다(자 `turn-end-observation` 이 강제한다).
      thoughts: thoughtCount,
      // ⭐ 「생각 채널로 왔지만 생각이 아닌 것」 — 봉투 배선이 붙기 «전»까지 이 수가 그 크기를 말한다.
      feedbackEnvelopes: feedbackEnvelopeChunks,
      termEnvelopes: termEnvelopeChunks,
      thoughtTruncated: thoughtTruncatedChunks,
    });
  };

  try {
    const personaId = ctx.personaId ?? chatPersonaId(sessionId);
    const projectId = handlers.projectId === undefined ? chatProjectId() : handlers.projectId ?? undefined;
    // DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT — a Terminal-mode turn carries the open cells (nothing in the Chat mode).
    // Capture this turn's own snapshot rather than retaining a mutable view-owned array.
    const conductor = handlers.conductor
      ? { cells: handlers.conductor.cells.map((cell) => ({ ...cell })), more: handlers.conductor.more }
      : null;
    const params = {
      sessionId,
      prompt: promptBlocks,
      // H-1 — the ACP debug envelope is opt-in like SSE `?debug-tap=on` (daemon still requires an operator).
      // DESKTOP-PROJECT-CHAT-BIND — `projectId` names the project of a `/chat?project=<id>` conversation.
      // CHAT-DRAWS-TABLES-AND-PAGES — `chatWidgets`: this page draws a table and a page of an answer (src/acp/chat-shows.ts).
      _meta: { elanous: { chatWidgets: true, heldList: true, ...(handlers.heldId ? { heldId: handlers.heldId } : {}), ...(handlers.typedText !== undefined && (handlers.userContent?.length || handlers.typedText !== userText) ? { typedText: handlers.typedText } : {}), ...(phoneWidthNow() ? { chatPhone: true } : {}), ...(handlers.spoken ? { spoken: true } : {}), messageId, ...(handlers.typedAt !== undefined ? { typed: { at: handlers.typedAt, sent: Date.now() } } : {}), ...besidePage(userText, handlers.typedText), ...(personaId ? { pwaPersonaId: personaId } : {}), ...(projectId ? { projectId } : {}), ...(conductor ? { conductor } : {}), ...(handlers.debugTap === true ? { debugTap: true } : {}) } },
    };
    let res: { stopReason?: string; _meta?: { elanousAnswer?: string; elanousHeld?: string } } | undefined;
    // An earlier try with this id did reach the service: the message is not sent twice.
    const arrivedBefore = (error: unknown): typeof res => {
      if (handlers.messageId && String((error as Error)?.message).includes('message ID reused')) return { stopReason: 'cancelled', _meta: { elanousHeld: 'gone' } };
      throw error;
    };
    // Sent into a line that was already lost: it cannot have arrived, so it goes for the first time when the line is back.
    const lineIsLost = (): boolean => current.state === 'CLOSED' || current.state === 'FAILED';
    let mayHaveArrived = false;
    for (;;) {
      const goesNow = !lineIsLost();
      // Nobody knows whether an earlier try arrived. `again`: a service that knows this message gives its answer; one that does not (it
      // was started anew) says «unsure» and does not run it by itself. A held message left the service's list with the first try.
      const said = mayHaveArrived ? { ...params, _meta: { elanous: { ...params._meta.elanous, heldId: undefined, again: handlers.heldId ?? messageId } } } : params;
      try {
        res = await current.send('session/prompt', said).catch(arrivedBefore) as typeof res;
        if (cut && typeof res?._meta?.elanousAnswer === 'string') {
          cumulativeText = res._meta.elanousAnswer;
          handlers.onPartial?.(cumulativeText, 0);
        }
        break;
      } catch (error) {
        if (!handlers.reconnect || signal?.aborted || !lineIsLost()) throw error;
        mayHaveArrived ||= goesNow;
        off();
        cut = true;
        const before = replacement;
        replacement = await handlers.reconnect(receive);
        before?.close();
        current = replacement;
        if (signal?.aborted) {
          void current.send('session/cancel', { sessionId }).catch(() => {});
          throw new Error('aborted');
        }
        off = current.on('sessionUpdate', receive);
      }
    }
    const persona = await personaPromise;
    const stopReason = res?.stopReason ?? 'end_turn';
    // ⛔⭐ 턴이 끝났는데 생각이 «열린 채»면 닫는다 — 본문 없이 끝나는 턴(툴만 돈 경우)이 있다.
    //   그대로 두면 렌더러가 영영 맥박치는 알약을 그린다.
    closeActiveThought();
    emitEnd({ stopReason });
    const hasNonTextBlock = imageCount > 0 || toolCount > 0 || mcpAppCount > 0 || thoughtCount > 0 || appliedFeedbackEnvelopeCount > 0;
    const message: ChatMessage = {
      id: `m-acp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      text: cumulativeText,
      finalTextStart,
      ...(isIncompleteChatStopReason(stopReason) ? { incomplete: true } : {}),
      timestamp: Date.now(),
      turnStartedAt,
      meta: { provider: ctx.provider, stopReason },
      ...(persona ? { persona } : {}),
      ...(hasSourceUsage(sourceUsage) && !isIncompleteChatStopReason(stopReason) ? { sourceUsage } : {}),
      ...(hasNonTextBlock ? { blocks: stopReason === 'aborted' || stopReason === 'cancelled' ? stopTogetherCards(snapshot()) : snapshot() } : {}),
    };
    // ACP `session/prompt` response carries no sessionId — caller bound the
    // session at handshake time (connectAcp({sessionId})). newSessionId is
    // undefined by definition; ChatLayout's setSessionId stays a no-op for
    // self ACP turns.
    return { message, ...(res?._meta?.elanousHeld ? { held: res._meta.elanousHeld } : {}) };
  } catch (err) {
    // ⛔⭐⭐⭐ **실패한 턴도 「끝」을 낸다.** 안 그러면 관측에는 ***시작만 있고 끝이 없는 턴***이 남고,
    //   그것은 「도는 중」과 구별되지 않는다. ⚠️ 되던져서 호출자 계약은 불변으로 둔다.
    emitEnd({
      stopReason: signal?.aborted === true ? 'aborted' : 'error',
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  } finally {
    // ⛔⭐⭐ **실패·중단에도 「생각」을 닫는다** — 무인 리뷰 must-fix(사후 리뷰 · PR #11308):
    //   *"`acp.send()` 가 reject/abort 되면 정상 반환 «뒤에만» 있는 `closeActiveThought()` 가
    //   실행되지 않아 ***열린 ThinkingPill 이 남는다***."*
    //   🔑 맥박치는 알약은 「아직 생각 중」이라고 «거짓말»한다 — 턴은 이미 죽었는데.
    //   ⚠️ 정상 경로에서 이미 닫혔으면 이 호출은 no-op 이다(`done` 을 다시 세우지 않는다).
    //   ⛔⭐⭐ **닫기만 하면 «화면은 그대로 맥박친다»** — 실패 경로는 `message` 를 반환하지 못하므로
    //     ***호출자가 블록을 다시 받을 길이 이 콜백뿐이다.*** 그래서 실제로 닫았을 때만 스냅샷을 보낸다.
    if (closeActiveThought()) handlers.onPartialBlocks?.(snapshot());
    if (signal) signal.removeEventListener('abort', onAbort);
    off();
    replacement?.close();
  }
}

/** CV-1 (PLAN-pwa-webterm-voice-control v1.2 §5 · 2026-05-07) — observer for
 *  ACP `session/update` notifications on the chat client. The companion to
 *  `runChatTurnObserver` (SSE-based cross-tab fanout); this one taps the
 *  cross-surface ACP broadcaster so turns started on **other surfaces**
 *  (webterm `:agent`, TUI, multi-agent broadcasters) materialize as
 *  assistant placeholders in the chat history.
 *
 *  Why ACP and not SSE? webterm `:agent` (terminal/repl/exec) does NOT
 *  publish into the daemon `chatEventBus` — it only fires ACP broadcasts
 *  through `getActiveAcpBroadcaster`. So SSE observer never sees those
 *  turns; ACP listener is the only path to mirror them into chat.
 *
 *  Dedupe (Q1=A1) — when a chat-tab POST is in-flight, the SSE path owns
 *  that turn's bubble and the ACP broadcaster fires the same chunks (chat
 *  REST `handlePromptStreamPost` dual-emit). The host returns `true` from
 *  `isLocalTurnInFlight` and we drop those events so we don't render two
 *  placeholders for the same turn. Same gate also applies when the host's
 *  SSE observer (`runChatTurnObserver`) is mid-bubble for a foreign chat
 *  tab — supply `isRemoteSseTurnInFlight` to suppress double mirror.
 *
 *  Webterm `:agent` announces begin/end explicitly. Legacy ACP streams
 *  without those signals retain the idle fallback.
 */
export interface AcpForeignTurnHandlers {
  /** Allocate an empty assistant placeholder for the foreign turn and
   *  return its id. Return `null` to skip the turn entirely. */
  /** An Automation begins in this conversation: the line it sends. */
  onAutomationLine?: (text: string) => void;
  onPlaceholder: (info: { sessionId: string }) => string | null;
  /** Per-event snapshot push. `blocks` is freshly cloned per call. */
  onPartialBlocks: (placeholderId: string, blocks: ChatBlock[]) => void;
  /** Optional — fires after the idle timer elapses. Host typically just
   *  logs; the placeholder stays in history as a regular message. */
  onFinalize?: (placeholderId: string, info?: { stopReason: string; finalTextStart: number }) => void;
  /** Dedupe: chat-tab's own POST owns this turn — drop ACP fanout. */
  isLocalTurnInFlight?: () => boolean;
  /** Dedupe: SSE observer (`runChatTurnObserver`) is mid-bubble for a
   *  cross-tab foreign chat turn — drop ACP fanout to avoid dual
   *  placeholders. */
  isRemoteSseTurnInFlight?: () => boolean;
  /** Idle ms after which the placeholder is considered final. Default
   *  3000. webterm `:agent` does not broadcast turn-end; this heuristic
   *  is the boundary. */
  idleFinalizeMs?: number;
}

interface AcpSessionUpdateContent {
  type?: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
}

interface AcpSessionUpdate {
  sessionUpdate?: string;
  _meta?: {
    elanous?: { textOperation?: 'replace' };
    elanousAutomation?: boolean;
    elanousTurn?: { phase?: string; text?: string; stopReason?: string; messageId?: string };
    elanousSourceUsage?: unknown;
  };
  content?: AcpSessionUpdateContent;
  toolCallId?: string;
  rawInput?: Record<string, unknown>;
  title?: string;
  status?: string;
  /** ⛔⭐ ACP 표준 칸. 데몬은 «이미» 채워 보내는데(실측 2026-08-21) 이 타입에 «없어서»
   *  ACP 경로가 그것을 볼 수 없었고, 그래서 MCP Apps 위젯이 영영 안 떴다.
   *  ⇒ 「타입에 없다」가 「값이 없다」로 «조용히» 바뀐 자리다. */
  rawOutput?: unknown;
  text?: string;
  stopReason?: string;
}

interface AcpSessionUpdateParams {
  sessionId?: string;
  update?: AcpSessionUpdate;
}

export function runAcpForeignTurnObserver(
  acp: AcpConnection,
  sessionId: string,
  handlers: AcpForeignTurnHandlers,
): () => void {
  const idleMs = handlers.idleFinalizeMs ?? 3000;
  let placeholderId: string | null = null;
  let blocks: ChatBlock[] = [];
  let textIdx = -1;
  let imageCount = 0;
  let toolCount = 0;
  let explicitTurn = false;
  let finalTextStart = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const reset = (): void => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    placeholderId = null;
    blocks = [];
    textIdx = -1;
    imageCount = 0;
    toolCount = 0;
    explicitTurn = false;
    finalTextStart = 0;
  };

  const armIdle = (): void => {
    if (explicitTurn) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      const ph = placeholderId;
      // ⛔⭐📏 17차 `[F]`: 이 경로에는 «끝 관측이 통째로 없었다» — `foreign-turn.start` 만 있었다.
      //   ⭐ 수는 ***`reset()` «전»에*** 읽는다. `reset()` 이 카운터를 0 으로 되돌리므로
      //     뒤에서 읽으면 ***항상 0*** 이 된다(퇴화 검사 ⓑ「항상 영」의 교과서적 자리).
      //   ⭐ `handlers.onFinalize` 유무와 «무관하게» 낸다 — 「턴이 끝났다」는 그 핸들러의 사정이 아니다.
      //   ⚠️ 이 경로는 `mcpAppCount`·`feedbackCount` 를 «세지 않는다» ⇒ 그 축은 «넣지 않는다».
      //     0 을 내면 ***「측정 불가」가 「없다」로 둔갑한다***(`MANUAL-time-and-windows` ⑩).
      //   ⛔ 스프레드(`...counted`)로 넣지 «마라» — 자가 정적으로 못 본다(실측: 그래서 한 번 걸렸다).
      if (ph) debugLog('webterm.chat.acp.foreign-turn.end', { id: ph, images: imageCount, tools: toolCount });
      reset();
      if (ph && handlers.onFinalize) {
        try {
          handlers.onFinalize(ph);
        } catch (e) {
          debugLog('webterm.chat.acp.finalize.error', { reason: String(e) });
        }
      }
    }, idleMs);
  };

  const snapshot = (): ChatBlock[] => blocks.map((b) => ({ ...b }));

  const ensurePlaceholder = (): boolean => {
    if (placeholderId !== null) return true;
    const id = handlers.onPlaceholder({ sessionId });
    if (id === null) return false;
    placeholderId = id;
    debugLog('webterm.chat.acp.foreign-turn.start', { id });
    return true;
  };

  const finishIncomplete = (): void => {
    const ph = placeholderId;
    if (!ph) return;
    debugLog('webterm.chat.acp.foreign-turn.end', { id: ph, images: imageCount, tools: toolCount });
    reset();
    handlers.onFinalize?.(ph, { stopReason: 'error', finalTextStart: 0 });
  };

  const off = acp.on('sessionUpdate', (frame: AcpFrame) => {
    if (handlers.isLocalTurnInFlight?.()) return;
    if (handlers.isRemoteSseTurnInFlight?.()) return;
    const params = frame.params as AcpSessionUpdateParams | undefined;
    if (!params || params.sessionId !== sessionId) return;
    const update = params.update;
    if (!update) return;

    // The first line of an Automation: no window typed it, so it comes from the service.
    if (update.sessionUpdate === 'user_message_chunk') {
      if (update._meta?.elanousAutomation === true && typeof update.content?.text === 'string') handlers.onAutomationLine?.(update.content.text);
      return;
    }

    const turnBoundary = update._meta?.elanousTurn;
    if (turnBoundary?.phase === 'begin' || update.sessionUpdate === 'elanous_turn_begin') {
      // The server now owns this boundary. Do not infer completion from silence.
      if (placeholderId !== null) finishIncomplete();
      explicitTurn = true;
      // A page that joins while the answer is written gets the whole text so far with this signal.
      if (ensurePlaceholder() && typeof turnBoundary?.text === 'string' && turnBoundary.text) {
        textIdx = blocks.length;
        blocks.push({ kind: 'text', text: turnBoundary.text });
        handlers.onPartialBlocks(placeholderId!, snapshot());
      }
      return;
    }
    if (turnBoundary?.phase === 'end' || update.sessionUpdate === 'elanous_turn_end') {
      // A page may join after the begin but before the end.
      if (!explicitTurn && placeholderId === null) return;
      const ph = placeholderId;
      let finalStart = finalTextStart;
      const finalText = turnBoundary?.text ?? update.text;
      const stopReason = turnBoundary?.stopReason ?? update.stopReason;
      const finalTextIsAuthoritative = typeof finalText === 'string'
        && (finalText.length > 0 || !isIncompleteChatStopReason(stopReason));
      if (ph && finalTextIsAuthoritative && typeof finalText === 'string') {
        const authoritativeText = finalText;
        const streamedText = textIdx === -1 ? '' : (blocks[textIdx] as Extract<ChatBlock, { kind: 'text' }>).text;
        // Keep the pre-tool boundary only when that exact prose is still the
        // beginning of the server's final body. The post-tool prose may change.
        if (!authoritativeText.startsWith(streamedText.slice(0, finalTextStart))) finalStart = 0;
        if (textIdx === -1) {
          textIdx = blocks.length;
          blocks.push({ kind: 'text', text: authoritativeText });
        } else {
          blocks[textIdx] = { kind: 'text', text: authoritativeText };
        }
        handlers.onPartialBlocks(ph, snapshot());
      } else if (finalText === '') {
        // A cancelled/failed runner may have streamed a useful partial answer.
        finalStart = 0;
      }
      if (ph) debugLog('webterm.chat.acp.foreign-turn.end', { id: ph, images: imageCount, tools: toolCount });
      reset();
      if (ph) handlers.onFinalize?.(ph, { stopReason: stopReason ?? 'error', finalTextStart: finalStart });
      return;
    }

    let consumed = false;

    if (update.sessionUpdate === 'agent_message_chunk') {
      const content = update.content;
      if (content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0) {
        if (!ensurePlaceholder()) return;
        const delta = content.text;
        if (textIdx === -1) {
          textIdx = blocks.length;
          blocks.push({ kind: 'text', text: delta });
        } else {
          const prev = blocks[textIdx] as Extract<ChatBlock, { kind: 'text' }>;
          blocks[textIdx] = { kind: 'text', text: prev.text + delta };
        }
        consumed = true;
      } else if (
        content?.type === 'image'
        && typeof content.data === 'string'
        && typeof content.mimeType === 'string'
      ) {
        if (!ensurePlaceholder()) return;
        imageCount += 1;
        const block: Extract<ChatBlock, { kind: 'image' }> = {
          kind: 'image',
          src: content.data,
          mediaType: content.mimeType,
        };
        if (typeof content.uri === 'string') block.alt = content.uri;
        blocks.push(block);
        consumed = true;
      }
    } else if (update.sessionUpdate === 'tool_call' && typeof update.toolCallId === 'string') {
      if (!ensurePlaceholder()) return;
      if (explicitTurn && textIdx !== -1) finalTextStart = (blocks[textIdx] as Extract<ChatBlock, { kind: 'text' }>).text.length;
      toolCount += 1;
      blocks.push({
        kind: 'tool_use',
        id: update.toolCallId,
        name: update.title ?? '',
        status: 'running',
        startedAt: Date.now(),
        ...(update.rawInput ? { args: update.rawInput } : {}),
      });
      startTogetherCard(blocks, update.title ?? '', update.toolCallId, update.rawInput);
      consumed = true;
    } else if (update.sessionUpdate === 'tool_call_update' && typeof update.toolCallId === 'string') {
      if (!ensurePlaceholder()) return;
      const idx = blocks.findIndex(
        (b) => b.kind === 'tool_use' && b.id === update.toolCallId,
      );
      const previous = idx >= 0 ? (blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>).status : 'running';
      const { status, failure } = update.status === 'completed' || update.status === 'failed'
        ? settled(update.status === 'completed', update.rawOutput) : { status: previous, failure: undefined };
      if (idx === -1) {
        toolCount += 1;
        blocks.push({
          kind: 'tool_use',
          id: update.toolCallId,
          name: update.title ?? '',
          status,
          ...(failure ? { failure } : {}),
          startedAt: Date.now(),
          ...(status !== 'running' ? { endedAt: Date.now() } : {}),
          ...(update.title ? { summary: update.title } : {}),
        });
      } else {
        const prev = blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>;
        const browser = browserFactsOf(prev.name, update.rawOutput);
        blocks[idx] = {
          ...prev,
          status,
          ...(failure ? { failure } : {}),
          ...(status !== 'running' ? { endedAt: Date.now() } : {}),
          ...(update.title ? { summary: update.title } : {}),
          ...(browser ? { browser } : {}),
        };
      }
      const toolName = idx >= 0 ? (blocks[idx] as Extract<ChatBlock, { kind: 'tool_use' }>).name : update.title ?? '';
      if (status !== 'running' || update.rawOutput !== undefined) pushToolCards(blocks, update.rawOutput, toolName, update.toolCallId);
      pushScheduleBlock(blocks, toolName, update.rawOutput);
      pushDeployResult(blocks, update.toolCallId, toolName, update.rawOutput);
      pushTerminalRun(blocks, update.toolCallId, toolName, update.rawOutput);
      consumed = true;
    }

    if (!consumed || placeholderId === null) return;
    handlers.onPartialBlocks(placeholderId, snapshot());
    armIdle();
  });

  const offState = typeof acp.onState === 'function'
    ? acp.onState((state) => { if ((state === 'FAILED' || state === 'CLOSED') && explicitTurn) finishIncomplete(); })
    : () => {};

  return () => {
    if (explicitTurn) finishIncomplete();
    offState();
    off();
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
}
