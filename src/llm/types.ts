// Type-only leaf for the LLM message · stream · provider contract (CHAIN-CUT-3). src/llm.ts re-exports these unchanged;
// modules that need only the types import this file instead of src/llm.ts (14k lines · ~100 runtime imports).
import type { LLMToolSpec } from './tool-spec.js';
import type { LLMUsage } from '../prompt-cache/types.js';
import type { TurnNoProgressFire } from './turn-progress.js';
import type { TurnUri } from '../mss/uri/brand.js';
import type { UsageRole } from '../user-config/model-roles.js';
import type { PendingInterjection } from '../chat/interjection-types.js';

/** Where an LLM call's provider/model selection came from (session-runtime/llm-call-gateway.ts re-exports it). */
export type LlmCallSelectionSource = 'session' | 'config' | 'explicit' | 'fallback';

/**
 * A single block inside a multimodal user/assistant message. Provider
 * adapters map this to their wire format:
 *   - Anthropic image: { type:'image', source:{ type:'base64', media_type, data } }
 *   - OpenAI/Grok/Local image: { type:'image_url', image_url:{ url:'data:…;base64,…' } }
 *
 * Phase A adds two more variants for native tool rounds:
 *   - tool_use: assistant-side invocation block (Anthropic native; OpenAI
 *     boundary converts to the `tool_calls` field on the assistant message).
 *   - tool_result: user-side result block (Anthropic native; OpenAI boundary
 *     splits into `{role:'tool', tool_call_id}` wire messages — so a single
 *     LLMMessage can expand into N wire messages on the OpenAI side).
 */
/** Inner content items allowed inside a `tool_result.content` array. A
 *  subset of ContentBlock — text + image only. Used by tools that
 *  produce visual output (WT-C-2 WebTerminalScreenshot) so vision-
 *  capable models receive the bytes as an actual image input rather
 *  than a base64 string buried in JSON. Wire layer fans out per
 *  provider: Anthropic passes through, OpenAI/Codex/Gemini fall back
 *  to text-only metadata (image dropped) since their tool-result wire
 *  shape doesn't accept inline image bytes. */
export type ToolResultContentItem =
  | { type: 'text';  text: string }
  | { type: 'image'; mediaType: string; base64: string };

/** 도구 호출에 딸려 «다음 턴에 그대로 되돌려야 하는» 제공자 메타.
 *  - `thoughtSignature`: Gemini OpenAI-compat.
 *  - `reasoningDetails`: OpenRouter `reasoning_details[]` — 2026-09-23 · Kimi K3·GLM 은 도구 루프에서 이전 추론을
 *    되돌려 받아야 한다(Kimi 공식 문서: 「K3 는 다중 턴·도구 호출 루프에서 필수」 · OpenRouter 가 이 배열로 통일). */
export interface ProviderToolMeta { thoughtSignature?: string; reasoningDetails?: Array<Record<string, unknown>> }
/** OR-TOOLARGS-REPAIR — 깨진 도구 인자의 요약(원문은 싣지 않는다 · 길이와 끝난 이유만). */
export interface ToolArgsInvalid { chars: number; finishReason: string | null }

export type ContentBlock =
  /** `providerMeta` — OR-DEEPSEEK-TUNE: OpenRouter deepseek/* 의 «도구 없는» assistant 턴 추론(reasoning_details) 운반. 다른 경로는 안 싣는다. */
  | { type: 'text';  text: string; providerMeta?: ProviderToolMeta }
  | { type: 'image'; mediaType: string; base64: string }
  | { type: 'audio'; mediaType: string; base64: string }
  | { type: 'video'; mediaType: string; base64: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; providerMeta?: ProviderToolMeta }
  | { type: 'tool_result'; tool_use_id: string; content: string | ToolResultContentItem[]; isError?: boolean };

export interface LLMMessage {
  /** Display-only service notice. */
  chatNotice?: true;
  /** Local history ownership; never forwarded to the model provider. */
  botTurnOwner?: string;
  role: 'system' | 'user' | 'assistant';
  /** Runtime check text stored separately from the answer; not sent to model providers. */
  finalAnswerCheckText?: string;
  /** Plain string for text-only messages; ContentBlock[] when images are mixed in. */
  content: string | ContentBlock[];
  /** Codex Responses message phase, preserved when replaying a stateless turn. */
  phase?: 'commentary' | 'partial_answer' | 'final_answer';
  /** Opaque Codex stateless reasoning items, before this assistant message. */
  codexReasoningItems?: Array<{ type: 'reasoning'; encrypted_content: string; summary: unknown[]; id?: string }>;
  /** TUI-PROMPT-CACHE-PREFIX — a `system` message whose text changes between
   *  requests of one session (seat boot card · git snapshot · memory · self
   *  health · per-turn guidance). The Codex Responses serializer keeps these
   *  OUT of `instructions` (which must stay byte-stable for prompt-cache
   *  prefix reuse) and sends them as a `developer` item placed just before
   *  the latest user message. Other providers ignore the flag. */
  cacheVolatile?: boolean;
  /** Internal dashboard-only marker for system messages injected for one
   *  request. It is deliberately ignored by provider serializers and removed
   *  before a compacted transcript is persisted. */
  transientPreamble?: true;
  /** Internal marker for the user message belonging to the active turn. */
  transientTurnUser?: true;
  /** Compactor-only provenance of a user row (`from.kind` of the stored row; ignored by every serializer). Present and
   *  not 'human' = machine mail / system notice, never preserved as the person's words (CEO-UTTERANCE-TAGGED-LAST ④). */
  speaker?: 'human' | 'agent' | 'system';
}

/** Events produced by a streaming provider call. Text deltas arrive
 *  incrementally; tool_call events are emitted as COMPLETE units once
 *  the provider finishes streaming the tool_use block — callers don't
 *  see partial argument JSON. `usage` is provider-specific telemetry
 *  (currently Anthropic only) — consumers that don't care should
 *  ignore it; `textOnly()` filters it out. */
export type LLMStreamEvent =
  | { type: 'text'; delta: string; phase?: 'commentary' | 'final' }
  | { type: 'finish'; reason: string }
  | { type: 'text_phase'; phase: 'commentary' | 'final' }
  | { type: 'turn_end'; endTurn: boolean }
  | { type: 'codex_reasoning_item'; item: { type: 'reasoning'; encrypted_content: string; summary: unknown[]; id?: string } }
  | {
      type: 'tool_call';
      id: string;
      name: string;
      args: Record<string, unknown>;
      /** Optional provider-specific tool-call metadata. Currently used
       *  by Gemini OpenAI-compat to round-trip `thought_signature` —
       *  without it, the next-turn API call returns 400 INVALID_ARGUMENT
       *  ("Function call is missing a thought_signature"). Other
       *  providers ignore this field. */
      providerMeta?: ProviderToolMeta;
      /** OR-TOOLARGS-REPAIR (2026-10-10) — 인자 JSON 이 깨져(잘림·문법 오류) 파싱에 실패했다는 표지.
       *  ⛔ OpenRouter 경로(`parseOpenAISSELines` 의 `flagInvalidToolArgs`)에서만 실린다 — 다른 공급자는 종전대로
       *  `{}` 로 대체되고 이 칸이 없다. 실리면 `args` 는 `{}` 이고, 도구 루프는 실행하지 않고 오류 결과를 돌려준다. */
      argsInvalid?: ToolArgsInvalid;
    }
  /** Reasoning-summary delta from Codex Responses API (gpt-5 family).
   *  `summary_part_added` is a separator marking the boundary between
   *  successive summary parts (think: paragraph break in the model's
   *  internal reasoning trace). `summary_delta` carries the streamed
   *  text within one part. Only emitted when the request body opts in
   *  with `reasoning: { summary: ... }` and `include:
   *  ["reasoning.encrypted_content"]`. Other providers ignore this
   *  event; `textOnly()` filters it out so existing callers see only
   *  the user-visible answer text. */
  | { type: 'reasoning'; kind: 'summary_part_added'; summaryIndex?: number }
  | { type: 'reasoning'; kind: 'summary_delta'; delta: string; summaryIndex?: number }
  /** Inline thinking trace from OpenAI-compat servers that ship
   *  `delta.reasoning_content` (qwen 3.6 / qwen3 thinking variants
   *  via LM Studio, gpt-oss, deepseek-r1). Wire shape mirrors `text`
   *  but is segregated so the dashboard can route it into the
   *  thinking pane instead of the assistant message body. `textOnly()`
   *  filters it out → no behavior change for legacy callers. */
  | { type: 'reasoning'; kind: 'inline_delta'; delta: string }
  /** Server-side image generation result (OpenAI Responses API
   *  `image_generation_call` output item). Emitted when the Codex
   *  provider opted into `serverTools.imageGeneration` and the model
   *  invoked the built-in tool to produce an image. Carries the final
   *  base64 PNG and (optionally) the prompt the server actually used
   *  after its safety-rewrite. Other providers ignore this event;
   *  `textOnly()` filters it out so legacy text consumers see only
   *  the assistant message body. */
  | {
      type: 'image';
      mediaType: string;
      data: string;
      source?: string;
      revisedPrompt?: string;
    }
  | { type: 'usage'; usage: import('../prompt-cache/types.js').LLMUsage }
  /** Brain-reported session context occupancy, distinct from per-request billing usage. */
  | { type: 'context_window'; used: number; size: number; breakdown?: Record<string, number> }
  /** OR-DEEPSEEK-TUNE — 도구 호출이 없는 턴의 OpenRouter `reasoning_details`(스트림 끝에 한 번). deepseek/* 에서만 나온다. */
  | { type: 'reasoning_details'; details: Array<Record<string, unknown>> };

/** Tool-calling forcing (opencode parity · 2026-07-09). `'auto'` (default) lets
 *  the model decide; `'required'` forces at least one tool call; `'none'` blocks
 *  tools; `{name}` forces a specific tool. ⚠️ In streamLLMWithTools this is applied
 *  ONLY on turn 0 (then auto) — blanket forcing across all turns would prevent the
 *  model from ever emitting a final text answer (loop never terminates). */
export type ToolChoice = 'auto' | 'required' | 'none' | { name: string };

/** Per physical attempt. The consumer closes a successful stream on completion
 * or the next send. Failure closes it before any retry delay or compaction. */
export interface LLMRequestHooks {
  onRequestSent?(): void;
  onRequestFailed?(): void;
}

export interface LLMOpts extends LLMRequestHooks {
  model?: string;
  /** REVIEW-NATIVE-ACP-CHANNELS — the call must run on the subscription only: a provider with a login and a paid key route (grok: XAI/GROK
   *  API key · the 401 → key downgrade; openai-codex: `llm.apiKey`) refuses instead of paying. Providers with no paid route inside them ignore it. */
  subscriptionOnly?: boolean;
  /** Next to `subscriptionOnly`, for the owner's own things only: the AI the owner chose has no login here, just the key he wrote down for it.
   *  That key may answer; the call still never moves on to another brain that costs money. Never set it for a guest. */
  ownKey?: boolean;
  /** Text in, text out: only a brain on the list in llm/words-only.ts may answer, and no tool goes along. */
  wordsOnly?: boolean;
  /** Require the Codex stream to resolve a named OAuth subscription before sending. */
  requireNamedSubscription?: boolean;
  /** A separately sourced OAuth subscription; never a key-based credential. */
  subscriptionCredential?: () => Promise<{ account: string; state: import('../oauth/store.js').ProviderAuthState } | null>;
  /** PAID-ROAD-BY-USE — the use this call serves (a row of llm/uses.yaml, or `terminal`). Without one it never goes on with a paid brain by itself. */
  use?: string;
  /** One line when the call goes on with a paid brain: the model really used, and why. */
  onPaidSwitch?(line: string): void;
  /** OpenRouter Chat Completions structured output. Other providers keep their existing wire body. */
  responseFormat?: { type: 'json_schema'; json_schema: { name: string; strict: true; schema: Record<string, unknown> } };
  /** Explicit research surface verdict from the turn router. Relaxes early
   *  exploration guards while retaining a finite tool-loop hard stop. */
  researchTurn?: boolean;
  /** GOAL-DRIVE-NARROW — this turn is a goal-drive continuation (side-effect budget); default = the TUI's one-shot mark. */
  driveContinuation?: boolean;
  /** SEAT-TOOL-LOOP — override the seat-loop detection ({@link isSeatToolLoop}); tests and sims pass it explicitly. */
  seatLoop?: boolean;
  /** This loop is a fleet body doing a whole goal (a child harness, a subagent), not a chat answer. Default = the ELANOUS_ELAN_BODY
   *  mark its launcher sets. A body works through the shell, so rounds without a file read never end its turn, and
   *  with no limit of its own it gets the seat's {@link SEAT_TOOL_LOOP_MAX_TURNS}, not the chat's. */
  bodyLoop?: boolean;
  /** Called at the last moment before a request leaves, with the road it takes, also after a change of provider. A road that turns out to be
   *  another one than its name says is named «<provider>:other-address». It may throw: then nothing is sent on that road. */
  beforeRequest?(road: string, model: string): void;
  /** Reports the provider and model actually attempted, including fallbacks. */
  onResolvedProvider?(provider: string, model: string): void;
  /** The actual provider session opened for this answer, when the backend exposes it. */
  onAnswerSession?(provider: string, model: string, sessionId: string): void;
  /** A provider whose answers normally carry the answering model got one without it: who answered is not known. */
  onUnnamedAnswer?(provider: string): void;
  /** Reports the name of the subscription account whose token this request uses (codex rotation). */
  onResolvedAccount?(account: string): void;
  temperature?: number;
  /** OpenAI-compatible frequency penalty; omitted keeps the provider default. */
  frequencyPenalty?: number;
  maxTokens?: number;
  /** Internal: distinguishes a caller cap from a role/model default passed to a provider. */
  maxTokensExplicit?: boolean;
  /** Set for prompts that explicitly request a substantial design or report. */
  longAnswer?: boolean;
  /** Receives the terminal provider reason, including after a continuation. */
  onFinishReason?(reason: string): void;
  /** The local tool router reached its turn limit and had no final synthesis. */
  onToolBudgetExhausted?(): void;
  signal?: AbortSignal;
  /** Override the text-stream idle watchdog per request (milliseconds). */
  streamIdleTimeoutMs?: number;
  /** ELN-TURN-STALL-WATCHDOG: no output progress (text · tool call · image) for this long while the stream stays open →
   *  abort the attempt and move to the next provider in the chain. Omitted: `llm.turnNoProgressMs` or 10 min. */
  turnNoProgressMs?: number;
  /** Told each time that watchdog fires, before the retry (or the give-up). Observation only — a throw is ignored. */
  onNoProgress?(fire: TurnNoProgressFire): void;
  /** Maximum wait for HTTP response headers for this request. */
  streamHeaderTimeoutMs?: number;
  /** Maximum wait for the first provider event; omitted preserves the family idle default. */
  streamFirstTokenTimeoutMs?: number;
  /** Whole stream upper bound across chunks and same-provider retries. */
  streamTotalTimeoutMs?: number;
  /** Optional per-request usage telemetry from the provider stream. */
  onUsage?(usage: LLMUsage): void;
  /** The subscription account that answers this request, by its name on this host — called again when the request moves to another. */
  onAccount?(name: string): void;
  onContextWindow?(window: { used: number; size: number; breakdown?: Record<string, number> }): void;
  /** Optional request-size policy. Providers that expose a serialized request
   *  can compact the normalized conversation before sending it. The callback
   *  is opt-in; providers without a serializer hook preserve their wire path. */
  requestSizeGuard?: {
    maxChars: number;
    /** Recovery is bound by the host guard to its session and archive policy. */
    recoverToolOutput?: (args: Record<string, unknown>) => unknown;
    /** Optional proactive compaction threshold; the hard cap stays maxChars. */
    compactAtChars?: number;
    compactMessages: (
      messages: LLMMessage[],
      info: { provider: string; requestChars: number; maxChars: number },
    ) => Promise<{ messages: LLMMessage[]; reason: string; commit?: () => void | Promise<void> } | null>;
    compactNext?: (
      messages: LLMMessage[],
      startIndex: number,
    ) => Promise<{ messages: LLMMessage[]; reason: string; nextIndex: number } | null>;
    /** TURN-REQUEST-SIZE-LOSS — last compaction rung: drop the oldest whole messages (pair-safe, archived) until
     *  `measure` (the exact serialized wire chars) is at most `targetChars`. Also the shrink before the one retry after
     *  a provider size rejection. */
    trimOldest?: (
      messages: LLMMessage[],
      measure: (messages: LLMMessage[]) => number,
      targetChars: number,
    ) => Promise<{ messages: LLMMessage[]; reason: string; dropped: number } | null>;
    /** Last rung: archive in-turn text/tool results until the wire fits. Honors the same archive policy as `trimOldest`. */
    shrinkOverCap?: (
      messages: LLMMessage[],
      measure: (messages: LLMMessage[]) => number,
      maxChars: number,
    ) => Promise<{ messages: LLMMessage[]; reason: string; shrunk: number } | null>;
    /** Target of `trimOldest` as a share of maxChars (`chat.requestSize.trimTargetRatio`). */
    trimTargetRatio?: number;
    /** Receives compacted provider messages so the tool-loop can replace its canonical history. */
    onCompacted?: (messages: LLMMessage[]) => void | Promise<void>;
    onMeasured?: (info: {
      provider: string;
      requestChars: number;
      maxChars: number;
      compacted: boolean;
      reason: string;
      previousChars?: number;
    }) => void;
  };
  /** Optional cap for text tool results accumulated into the conversation history.
   *  Oversized results are spilled to a local file and represented by head/tail. */
  toolResultInlineLimitBytes?: number;
  /** Optional model role attached to this request's usage observation. */
  usageRole?: UsageRole;
  /** A person reads this answer as it comes (chat window · TUI · messenger). Omitted for a mission, a relay request or any call whose
   *  answer a program reads: those get the model's words only, never a line meant for a person. When no provider is left the person
   *  reads the refusal as text; every other caller gets it as an error (ProviderFallbackError). */
  personReads?: boolean;
  /** Optional per-call metering phase; absent calls keep the existing ledger shape. */
  usagePhase?: string;
  /** Optional per-call self-dev job kind; absent calls keep the existing ledger shape. */
  usageJobKind?: string;
  /** Optional streamLLM usage-ledger site override (defaults to "stream-llm"). */
  usageSite?: string;
  /** Source of the model actually sent (observation only; never changes routing). */
  llmCallSelectionSource?: LlmCallSelectionSource;
  /** Why the brains before this one did not answer (observation only · PAID-CALL-SAYS-WHO-AND-WHY). */
  llmCallPassedOver?: string;
  /**
   * ⭐⭐⭐ `B3`(2026-08-19 · 대표 지시 ②) — ***턴 «안»으로 들어오는 사용자 발화의 배수구.***
   *
   * 대표: *"큐잉된게 설계된 타이밍에 들어가서 인터럽트? 비슷한게 걸리면서 기존 작업을 트리아지 해야"*
   *
   * ⛔ 종전엔 스트리밍 중 친 발화가 ***턴이 «끝난 뒤»***에야 나갔다(입력 루프 경계).
   * ⭐ ref codex(`core/src/session/turn.rs`)는 ***다음 모델 요청을 «만들기 직전»***에 배수한다:
   *     "Pending input is drained into history before building the next model request."
   *   그리고 유예를 «둘» 둔다 — ⓐ 턴 «시작» 직후 ⓑ 오토컴팩트 직후.
   * ⇒ 여기서는 ⓐ 를 그대로 지킨다(첫 바퀴는 원래 입력이 먼저 샘플링돼야 한다).
   *
   * ⚠️ 미주입이면 종전 동작 그대로 — 이 훅이 없으면 아무것도 배수되지 않는다.
   * ⛔ 호출자는 «비우면서» 돌려줘야 한다(같은 발화를 두 번 넣지 않기 위해).
   */
  drainPendingUserInput?: () => readonly PendingInterjection[];
  /** Per-call codex reasoning effort override (codex/gpt-5 family only).
   *  Wins over cfg.codexReasoning + reasoningLevel for THIS call so a
   *  reasoning-heavy op (e.g. 미션 멀티페이즈 분해) can request high/max
   *  effort without mutating global config. Ignored by non-codex providers. */
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** Tool definitions made available to the model for this turn. */
  tools?: LLMToolSpec[];
  /** Optional tool pool exposed only to the first tool-loop request. The
   *  normal `tools` pool remains active for later requests and hydration. */
  firstTurnTools?: LLMToolSpec[];
  /** Tool-calling forcing for THIS turn. In streamLLMWithTools it forces on
   *  turn 0 only, then reverts to auto so the model can finalize. See ToolChoice. */
  toolChoice?: ToolChoice;
  /** Max tool-loop turns for streamLLMWithTools. Defaults to
   *  TOOL_LOOP_MAX_TURNS_DEFAULT (6) — appropriate for chat. Skills
   *  and agents pass higher values (20–30) so multi-phase work has
   *  room to finish before the loop terminates. */
  maxTurns?: number;
  toolTurnMultiplier?: number;
  /** Override the slow-tool watchdog tick (ms). Defaults to SLOW_TOOL_TICK_MS.
   *  Primarily a test seam. */
  slowToolTickMs?: number;
  /** Conditional tool-loop budget extension. When a dispatched tool's name
   *  is in `tools`, the loop bound grows by `perCall` (bounded by
   *  `ceiling`). This lets a surface keep the tight per-family cap for
   *  ordinary turns (e.g. codex's re-read pathology brake) while granting
   *  extra rounds ONLY when a genuinely multi-round activity is underway —
   *  e.g. driving a headless coding-agent terminal (SpawnCodingAgentHeadless
   *  + PtyShell Snapshot/Send loop). Absent ⇒ no extension (default). */
  budgetGrant?: { tools: readonly string[]; perCall: number; ceiling: number };
  /** TUI-GOAL-LOOP-FRICTION(#46·#63) — «종결 신호» 도구 이름(예: goal loop 의 `update_goal`).
   *  ① 도구 예산·탐색 예산·후속 단계의 거부를 받지 않는다 — 완료 신호를 «TOOL CALL REJECTED» 로
   *    막으면 모델이 둘째 답 ⊕ 사과를 쓴다(#46).
   *  ② 한 턴의 호출이 «종결 신호뿐»이고 그 턴(또는 이전 도구 라운드)에 답 텍스트가 있으면, 신호를
   *    디스패치한 뒤 다음 모델 턴을 열지 않고 그 답으로 끝낸다 — 빈 턴 반복 → `[NO FINAL SYNTHESIS]`(#63) 차단.
   *  ③ 종결 신호를 받은 뒤의 빈 턴 포기에도 이미 쓴 답이 있으면 `[NO FINAL SYNTHESIS]` 를 붙이지 않는다.
   *  비우면(기본) 종전 동작 그대로. */
  terminalToolNames?: readonly string[];
  /** TUI-H1-GOALLOOP-EMPTY-TAIL — 호출자가 이 스트림 «앞»에 사람에게 답을 이미 보였다(예: goal loop 의 앞 iteration).
   *  그러면 종결 신호 뒤 빈 턴은 이 스트림에 쓴 답이 없어도 재촉·`[NO FINAL SYNTHESIS]` 없이 빈 답으로 끝낸다.
   *  비우면(기본) 종전대로 — 답이 «어디에도» 없을 때의 경고는 그대로 보인다. */
  terminalPriorAnswerVisible?: boolean;
  /** Goal-loop only: a validated completion ends the provider loop after tool results settle.
   *  Omitted for ordinary terminal tools, which may need a further answer turn. */
  terminalCompletionAccepted?: (name: string, args: Record<string, unknown>) => boolean;
  /** Prompt-caching toggle. Honored by Anthropic (attaches
   *  cache_control markers on system + tools + 2nd-to-last history
   *  message) and OpenAI (passes stream_options.include_usage so
   *  the automatic cache telemetry reaches us). OpenRouter `anthropic/*` ·
   *  `moonshotai/*` get part-level cache_control on system (first 2) + last 2
   *  messages (`src/prompt-cache/openrouter.ts`). Default `true`.
   *  Pass `false` for tests that pin the legacy wire shape. */
  promptCache?: boolean;
  /** Cache TTL tier. `'5m'` (default) is the ephemeral tier; `'1h'`
   *  is the extended tier (2x creation cost, same read cost).
   *  Anthropic-only; ignored by other providers. */
  promptCacheTTL?: '5m' | '1h';
  /** Test seam — override the Agent batch tick interval. */
  agentBatchTickIntervalMs?: number;
  /** PLAN §4.1 — TurnUri the checkpoint hook attaches captures to.
   *  Optional: when omitted, `streamLLMWithTools` mints a fresh URI so
   *  every tool-loop turn gets a stable checkpoint identity without
   *  forcing existing callers to thread the brand through. */
  turnUri?: TurnUri;
  /** Chat session id (context compaction · provider sticky routing).
   *  Absent for CLI / startup-script callers without a chat session
   *  context. */
  sessionId?: string;
  /** Server-side built-in tools the provider should advertise to the
   *  model alongside the caller-supplied `tools`. Each provider has
   *  its own native catalog (Codex: `image_generation` · `web_search`
   *  · Gemini: `googleSearch` · `codeExecution` · `urlContext`). The
   *  Codex provider currently honors `imageGeneration` — opting in
   *  lets the model spontaneously produce images mid-turn via the
   *  Responses API built-in tool. Streamed results surface as `image`
   *  events on the same stream the assistant text comes through.
   *  Other providers ignore unsupported keys. */
  serverTools?: {
    imageGeneration?: boolean | {
      size?: '1024x1024' | '1024x1536' | '1536x1024' | 'auto';
      quality?: 'low' | 'medium' | 'high' | 'auto';
      background?: 'transparent' | 'opaque' | 'auto';
    };
  };
  /** Unused configured fallbacks. The HTTP retry layer switches provider
   *  after k consecutive overload responses before spending those retries.
   *  Callers that already pinned a provider omit this (0). */
  remainingFallbacks?: number;
}

export interface LLMProvider {
  name: string;               // 'grok' | 'openai' | 'anthropic' | 'local'
  defaultModel: string;
  /** No provider-owned process remains alive between streamed turns. */
  processFreeBetweenTurns?: boolean;
  available(): boolean;
  /** Stream chunks of assistant text. Yields delta strings. Kept for
   *  callers that don't use tools — internally calls streamChat and
   *  filters to text events. */
  chat(messages: LLMMessage[], opts?: LLMOpts): AsyncGenerator<string, void, unknown>;
  /** Stream mixed text + tool_call events. Providers that don't
   *  support tools emit only text events even when opts.tools is set. */
  streamChat?(messages: LLMMessage[], opts?: LLMOpts): AsyncGenerator<LLMStreamEvent, void, unknown>;
  /** ACP-LLM-PR2-SESSION — true when this provider delivers urgent user input into its running answer itself
   *  (drains `drainPendingUserInput` on `onUrgentSteer`), so the tool loop must not cut the stream for it. */
  steersInPlace?(): boolean;
}
