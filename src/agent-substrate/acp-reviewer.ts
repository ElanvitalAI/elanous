// ── ACP Claude Code 를 PR 리뷰어 substrate 의 llmReview seam 으로 ──
//
// PLAN-review-reactive-completion-loop §L2 의 ACP 독립심판(acp-judge)과 같은 substrate 를
// **read-only 리뷰**에도 노출한다. `reviewPullRequest(input, llmReview)` 의 llmReview 주입 seam 에
// ACP Claude Code(독립 프로세스·Opus 등 tier 지정)를 꽂아, buildReviewPrompt/parseReviewResult/
// renderReview 를 그대로 재사용한다 — API 리뷰어(gpt-5.6-sol)와 완전 동형 출력.
//
// ★ 왜 ACP 인가: 미션 구현·게이트와 다른 **독립 주체(Claude Code Opus)** 가 리뷰 → 단일모델 러버스탬프
//   불가. `elanous self review --acp` 창구가 이걸 대표 손에 쥐어준다.
// ★ tool-enabled(2026-07-23) — 종전 no-tools 우회를 걷어냈다. 근본 재진단: SDK 버전 skew 아님(우리·백엔드
//   둘 다 @agentclientprotocol/sdk 0.14.1). tool_call 세션 업데이트의 검증 실패는 **노이즈**(notification 은
//   응답 불필요·SDK 가 로그 후 계속). 종전 hang 의 진짜 원인 = approver 부재 시 퍼미션 **자동 취소**로 Read
//   툴이 반복 거부돼 정체. → **auto-allow approver**(대표 지시)로 해소. 이제 Opus 가 실제 레포 파일을 읽어
//   호출처/전체 문맥까지 검증(예: "grep 검증 권고" 류 지적을 스스로 확인). 재사용: AcpAgent + session/set_model.
import { liveBrainDoor, loadBrainDoorPolicy, type BrainDoor } from '../kit/brain-door/index.js';
import { AcpAgent, type AcpAgentOpts } from '../acp/client.js';
import { AcpAgentManager } from '../acp/agent-manager.js';
import { canonicalizeBackendId, getAcpBackend } from '../acp/backend-registry.js';
import { effectiveCodexAccountName, withCodexAccountOverride } from '../oauth/codex-account-override.js';
import { debug } from '../debug/log.js';
import type { ReviewImage } from './pr-reviewer.js';
import { isReadOnlyReviewTool } from './review-channel.js';
import { extractOpenedFilePathsFromToolCall } from './review-context-neighbors.js';

/** REVIEW-POOL-NO-VERDICT: the failure text of an ACP review turn the agent stopped (non-`end_turn`) with no text. */
export const ACP_REVIEW_STOP_PREFIX = 'acp-stop:';

export interface AcpReviewerOpts {
  /** 테스트용 ACP 에이전트 생성기. 지정하면 정식 창구 대신 이 seam을 사용한다. */
  createAgent?: (opts: AcpAgentOpts) => AcpAgent;
  /** ACP 에이전트 cwd — 리뷰어가 파일을 읽어 교차검증하므로 반드시 레포 루트를 준다. */
  cwd: string;
  /** ACP 백엔드 id (기본 claude = Claude Code via claude-code-acp). */
  backend?: string;
  /** The codex account `backend` was chosen with (`defaultReviewer`). Absent = the door names one. */
  account?: string;
  /** Per-review ACP spawn specification (subscription executor). */
  backendSpec?: import('../acp/backend-registry.js').AcpBackendSpec;
  /** Subscription child environment after billing credentials are removed. */
  env?: Record<string, string>;
  /** 모델 tier 별칭 (opus|sonnet|haiku 등). 지정 시 session/set_model 로 고정(백엔드 CLI 기본 위임 아님). */
  model?: string;
  // REVIEW-NO-SILENT-GLM-FALLBACK (#38337 · respondedModel was null on claude-acp results).
  /** The brain door asked for the default reviewer and its codex account. Default: the live door. */
  door?: Pick<BrainDoor, 'ask'>;
  /** Called once after a completed turn: `acp:<backend>` ⊕ the session's own current model (undefined = not advertised). */
  onResolved?: (provider: string, model: string | undefined) => void;
  /** Reports the ACP conversation used by the completed turn. */
  onSession?: (id: string | undefined) => void;
  /** Called once after a completed turn with normalized repo-relative paths opened by read-only tool calls. */
  onOpenedFiles?: (files: readonly string[]) => void;
  /** Prompt deadline in milliseconds. Defaults to 600 seconds for Claude and agy, 300 for other backends. */
  timeoutMs?: number;
  /** One deadline for spawn → initialize → session/new → model select (ms). A child that never answers ACP must not hang the review. Default min(timeoutMs, 60000). */
  handshakeTimeoutMs?: number;
  /**
   * ACP-REVIEW-VIA-TEAMCLAUDE: how a `claude` review without an explicit `backendSpec` finds the teamclaude
   * (cct) route. Default (production, non-injected) = `resolveTeamclaudeReviewRoute()`; an injected agent
   * without this seam does not probe the host.
   */
  resolveClaudeRoute?: () => import('../self-dev/review-provider-fallback.js').TeamclaudeReviewRoute
    | Promise<import('../self-dev/review-provider-fallback.js').TeamclaudeReviewRoute>;
}

// Tool-heavy Claude reviews exceeded 300s (OPC #25934), as did an agy review of a 90 KB diff (AGY-REVIEW-BUDGET).
const TOOL_HEAVY_ACP_REVIEW_TIMEOUT_SEC = 600;
const ACP_REVIEW_TIMEOUT_SEC = 300;

/** Default per-review deadline (seconds) when the caller gives none. */
export function defaultAcpReviewTimeoutSec(backend: string): number {
  const canonical = canonicalizeBackendId(backend);
  return canonical === 'claude' || canonical === 'agy' ? TOOL_HEAVY_ACP_REVIEW_TIMEOUT_SEC : ACP_REVIEW_TIMEOUT_SEC;
}

/** Who reviews: the ACP backend and, for codex, the account it was chosen with. The two stay together: one question to the door, one answer. */
export interface Reviewer { backend: string; account?: string }

/** The reviewer nobody named: the brain door's pick for role `review` (brain-door.yaml · uses.yaml review), as an ACP backend. It was a
 *  constant `codex` (JDG-S9, 08-01: claude-code-acp@0.16.2 lost tool notices), so codex paid for every unnamed review whatever it had
 *  left. A payer without a review body (the GLM plan · OpenRouter) is never asked. None left → an error with every reason. */
export function defaultReviewer(canRun: (backend: string) => boolean = () => true, door: Pick<BrainDoor, 'ask'> = liveBrainDoor()): Reviewer {
  const providers = Object.values(loadBrainDoorPolicy().policy?.providers ?? {});
  const bodyOf = (usage: string) => providers.find(p => p.usage === usage)?.mission ?? null;
  const pick = door.ask({ role: 'review', admit: c => { const b = bodyOf(c.provider); return b && canRun(b) ? null : 'no ACP reviewer for this payer'; } });
  if (!pick.ok) throw new Error(`no review brain: ${pick.refused}`);
  return { backend: bodyOf(pick.provider)!, ...(pick.account ? { account: pick.account } : {}) };
}

/** The final judge's default: the same door, only backends of the ACP registry (the judge's agent manager knows no others). */
export const defaultJudge = (door?: Pick<BrainDoor, 'ask'>): Reviewer => defaultReviewer(b => {
  try { getAcpBackend(b); return true; } catch { return false; }
}, door);

/** Run `fn` on the codex account this reviewer was chosen with; when only the backend was named, on the one the door ranks first for
 *  `review`. An account a person named, or one already chosen for this call, stays; when the door has no codex account left the body's own
 *  account choice decides (it never takes a refused one). */
export function withReviewAccount<T>({ backend, account }: Reviewer, fn: () => T, door: Pick<BrainDoor, 'ask'> = liveBrainDoor()): T {
  if (canonicalizeBackendId(backend) !== canonicalizeBackendId('codex') || effectiveCodexAccountName()) return fn();
  if (account) return withCodexAccountOverride(account, fn);
  const pick = door.ask({ role: 'review', admit: c => c.provider === 'codex' ? null : 'the reviewer is codex' });
  return pick.ok && pick.account ? withCodexAccountOverride(pick.account, fn) : fn();
}

/** Stable failureReason prefix carried through reviewPullRequest's fail-soft result. */
export const GROK_ACP_REVIEW_TIMEOUT = 'ACP_REVIEW_TIMEOUT:grok:';

// REVIEW-NATIVE-ACP-CHANNELS: the read-only rule moved to review-channel.ts (shared with the native channel) — re-exported here.
export { isReadOnlyReviewTool };

// 툴 사용 권장 프리앰블 — diff 는 진실의 일부일 뿐. 호출처/전체 파일을 읽어 검증하라(read-only 만).
const TOOL_REVIEW_PREAMBLE = [
  'You are reviewing an opened PR. The diff below is the primary evidence, but you MAY and SHOULD use',
  'your read-only tools (Read, Grep, Glob) to verify claims the diff alone cannot settle — e.g. whether a',
  'changed function has callers outside the diff, whether a new export is actually consumed, whether a type',
  'exists. Do NOT edit files, run mutating commands, push, or open PRs — review only. When done, reply with',
  'the review text in the required format.',
  '',
].join('\n');

/** agy (Antigravity CLI) reaches for its shell first; a refused command ends its turn silently. */
const AGY_REVIEW_PREAMBLE = [
  'Shell commands are refused in this review (read-only approval policy). Use only file read/search tools, or answer from the',
  'diff and context below.',
  '',
].join('\n');
const AGY_EMPTY_AFTER_DENY = 'Your shell command was refused (read-only review). Reply now with the full review in the required format, '
  + 'based on the diff and context you already have.';

/** ★ ACP 백엔드를 1회성 prompt→text 러너로 만들어 reviewPullRequest 의 llmReview 로 주입.
 *  - model 지정 시 selectSessionModel 로 tier 고정(picked 관측).
 *  - ⭐auto-allow permission approver — 리뷰어의 read-only 툴콜을 무조건 허가(대표 지시)해 Read 반복거부
 *    정체를 원천제거. 각 허가는 debug.log 로 각인(제1원칙 관측 관문 — 자동승인은 관측되는 결정).
 *  - timeout: 초과 시 실패를 확정하고 cancel·stop. 오류/타임아웃은 각인 후 rethrow → reviewPullRequest 가 fail-soft
 *    (reviewed=false)로 흡수, CLI 가 reviewed=false 를 "리뷰 실패"로 표면화(부분결과 오판 pass 방지). */
export function makeAcpReviewLLM(opts: AcpReviewerOpts): (prompt: string, images?: readonly ReviewImage[]) => Promise<string> {
  const review = async (requestedBackend: string, prompt: string, images?: readonly ReviewImage[]): Promise<string> => {
    const injected = Boolean(opts.createAgent);
    // The injected seam deliberately accepts arbitrary test backends. The
    // production path alone resolves aliases and transport through the factory.
    const backend = canonicalizeBackendId(requestedBackend);
    const timeoutMs = opts.timeoutMs ?? defaultAcpReviewTimeoutSec(backend) * 1000;
    // ACP-REVIEW-VIA-TEAMCLAUDE (대표 10-21): a claude review goes through teamclaude (multi-account proxy) when it
    //   answers with a base URL — same cct spawn as the subscription lane. No answer = the prior path, recorded.
    let backendSpec = opts.backendSpec;
    let childEnv = opts.env;
    const resolveClaudeRoute = backend === 'claude' && !opts.backendSpec
      ? opts.resolveClaudeRoute ?? (injected ? undefined
        : async () => (await import('../self-dev/review-provider-fallback.js')).resolveTeamclaudeReviewRoute())
      : undefined;
    if (resolveClaudeRoute) {
      let route: import('../self-dev/review-provider-fallback.js').TeamclaudeReviewRoute;
      try { route = await resolveClaudeRoute(); } catch { route = { reason: 'teamclaude-unavailable' }; }
      if (route.spawn) { backendSpec = route.spawn.backendSpec; childEnv = route.spawn.env; }
      debug.log('review.acp', 'claude-route', {
        viaTeamclaude: Boolean(route.spawn),
        baseUrlSet: Boolean(childEnv?.ANTHROPIC_BASE_URL),
        timeoutSec: Math.round(timeoutMs / 1000),
        reason: route.reason,
      });
    }
    // ⛔⭐⭐⭐ 백엔드 해석은 «`try` 밖»이라 여기서 던지면 아래 `catch` 의 `acp-review/error` 가
    //   «안 걸린다**. 그래서 `--acp-backend claude-code`(미등록) 같은 오타를 주면 레지스트리가
    //   ***`Unknown ACP backend "claude-code". Known: …"`*** 라는 «완벽한» 오류를 던지는데도
    //   `acp-review` 카테고리에 «아무것도 안 남았다**(2026-08-07 실측).
    //   ⛔ 더 나쁜 것: CLI 는 `reviewed=false` 일 때 *"관측: elanous logs --category acp-review"* 라
    //      «안내»한다 — ***도구가 「여기를 보라」고 말한 자리에 답이 없었다.***
    //   ⇒ 이 한 줄만 자기 catch 로 감싼다(전체 try 를 앞당기면 `start` 관측이 그 안으로 들어간다).
    // REVIEW-MIX-GEMINI-ACP: `agy` (Antigravity CLI · `agy acp`) is a hand spec, not a chat-selectable registry entry —
    //   a review on it reuses the same spec as the mission hand (src/acp/acp-hand-runner.ts AGY_ACP_HAND_SPEC).
    if (backend === 'agy' && !backendSpec && !injected) backendSpec = (await import('../acp/acp-hand-runner.js')).AGY_ACP_HAND_SPEC;
    let transport: string | null;
    try {
      transport = injected ? null : backendSpec?.transport ?? getAcpBackend(backend).transport ?? 'acp';
    } catch (e) {
      debug.log('acp-review', 'error', {
        requestedBackend, backend, stage: 'resolve-backend', message: (e as Error).message,
      }, { level: 'error' });
      throw e;
    }
    debug.log('acp-review', 'start', {
      requestedBackend,
      backend,
      transport,
      model: opts.model ?? '(default)',
      promptChars: prompt.length,
    });
    const startedAt = Date.now();
    let phase = 'spawn';
    let phaseStartedAt = startedAt;
    const enterPhase = (next: string): void => { phase = next; phaseStartedAt = Date.now(); };
    let allowed = 0;
    let denied = 0;
    const observedToolCalls = new Set<string>();
    const toolCallRecords = new Map<string, { kind?: unknown; title?: unknown; rawInput?: unknown; locations?: unknown; status?: unknown }>();
    const approvedPermissionPaths = new Set<string>();
    let capabilitiesObserved = false;
    const agentOpts: Omit<AcpAgentOpts, 'backendId'> = {
      cwd: opts.cwd,
      claudeReviewLaunch: backend === 'claude',
      ...(backendSpec ? { backendSpec, env: childEnv } : {}),
      log: (message) => debug.log('acp-review', 'agent-log', { backend, message }),
      onCapabilities: (capabilities) => {
        capabilitiesObserved = true;
        try {
          debug.log('acp-review', 'capabilities', {
            backend,
            protocolVersion: capabilities.protocolVersion,
            image: capabilities.prompt.image,
            audio: capabilities.prompt.audio,
            loadSession: capabilities.loadSession,
          });
        } catch {
          // Observation must not interrupt a review after negotiation.
        }
      },
      // ★ read-only 화이트리스트(#5171 셀프리뷰 지적) — 리뷰어의 Read/Grep/Glob 등만 자동허가, Write/Bash/
      //   Edit 등 변경·실행 툴은 거부(자율 리뷰라 HITL 없음·프리앰블만으론 인젝션 방어 불가·구조적 차단).
      permissionApprover: async (req) => {
        const ok = isReadOnlyReviewTool(req.kind, req.title);
        if (ok) {
          allowed++;
          for (const path of extractOpenedFilePathsFromToolCall(req, opts.cwd)) approvedPermissionPaths.add(path);
          debug.log('acp-review', 'permission-allow', { backend, n: allowed, title: req.title.slice(0, 80), kind: req.kind ?? null });
        }
        else { denied++; debug.log('acp-review', 'permission-deny', { backend, n: denied, title: req.title.slice(0, 80), kind: req.kind ?? null }); }
        return ok;
      },
    };
    // A review owns its manager and subprocess: the global manager caches
    // chat agents, whose callbacks and lifecycle must not be mutated here.
    // Grok's start can hang before the manager registers the subprocess;
    // own it directly so the handshake timeout can stop that child.
    const directAgent = injected || Boolean(backendSpec) || backend === 'grok';
    const reviewManager = directAgent ? undefined : new AcpAgentManager();
    let agent: AcpAgent | undefined;
    let sessionId: string | undefined;
    let pickedModelId: string | undefined;
    let respondedModel: string | undefined;
    let text = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handshakeTimeoutMs = opts.handshakeTimeoutMs ?? Math.min(timeoutMs, 60_000);
    const handshakeDeadline = Date.now() + handshakeTimeoutMs;
    const withinHandshake = <T>(step: Promise<T>, budgetMs = handshakeTimeoutMs, startup?: AbortController): Promise<T> => {
      let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([step, new Promise<never>((_, reject) => {
        handshakeTimer = setTimeout(() => {
          debug.log('acp-review', 'handshake-timeout', { backend, phase, handshakeTimeoutMs: budgetMs }, { level: 'error' });
          reject(new Error(`ACP handshake timeout (${budgetMs}ms)`));
          startup?.abort();
        }, Math.max(0, Math.min(handshakeDeadline, Date.now() + budgetMs) - Date.now()));
      })]).finally(() => { if (handshakeTimer) clearTimeout(handshakeTimer); });
    };
    try {
      if (opts.createAgent) agent = opts.createAgent({ backendId: requestedBackend, ...agentOpts });
      else if (directAgent) agent = new AcpAgent({ backendId: requestedBackend, ...agentOpts });
      else {
        // getAgent owns both spawn and initialize; neither step is independently observable here.
        enterPhase('spawn-initialize');
        agent = await withinHandshake(reviewManager!.getAgent(requestedBackend, agentOpts));
      }
      if (directAgent) {
        enterPhase(injected ? 'initialize' : 'spawn-initialize');
        // AGY-EXEC-HANG: reuse the initialized child for the review. Only
        // startup gets the short probe budget; session and model keep their deadline.
        const initializeBudgetMs = backend === 'agy' ? Math.min(5_000, handshakeTimeoutMs) : handshakeTimeoutMs;
        const startup = backend === 'agy' ? new AbortController() : undefined;
        await withinHandshake(agent.start(startup?.signal), initializeBudgetMs, startup);
      }
      if (!capabilitiesObserved) {
        try {
          debug.log('acp-review', 'capabilities', {
            backend,
            protocolVersion: null,
            image: null,
            audio: null,
            loadSession: null,
          });
        } catch {
          // Observability must not interrupt a review.
        }
      }
      enterPhase('session-new');
      const sid = await withinHandshake(agent.newSession());
      sessionId = sid;
      if (opts.model) {
        enterPhase('model-select');
        const picked = await withinHandshake(agent.selectSessionModel(sid, opts.model));
        pickedModelId = picked?.modelId;
        debug.log('acp-review', 'model', { requested: opts.model, picked: picked?.name ?? null, backend });
      }
      enterPhase('prompt');
      // ⭐⭐ `P4b` 멀티미디어 — 이미지를 «별도 ContentBlock» 으로 싣는다.
      //   ⛔ 광고를 «먼저 본다** — 백엔드가 image 를 안 받는다고 말하면 안 보낸다. 보내 봐야
      //      거절이 이 층보다 훨씬 읽기 어려운 자리에서 나고, 그 거절은 리뷰 실패로 보인다.
      //   📏 2026-08-07 실측으로 둘 다 `image: true` 다(claude ⊕ codex-app-server). 그전엔
      //      codex 가 «자기 광고를 안 해» null 로 보였고, 그것이 두 창 동안 이 축을 막았다.
      const advertisedImage = agent.getCapabilities?.()?.prompt.image === true;
      const imageBlocks = advertisedImage && images
        ? images.map((image) => ({ type: 'image' as const, mimeType: image.mimeType, data: image.data }))
        : [];
      if (images?.length) {
        try {
          debug.log('acp-review', 'images', {
            backend,
            requested: images.length,
            sent: imageBlocks.length,
            advertisedImage,
            // ⛔ 「보냈다」와 「받아 준다고 말했다」를 «다른 칸»으로 둔다 — 하나로 접으면
            //   백엔드가 광고를 안 할 때 「이미지가 없었다」로 읽힌다.
            labels: images.map((image) => image.label).slice(0, 4),
          });
        } catch {
          // Observation must not prevent the review from running.
        }
      }
      const onUpdate = (u: Parameters<Parameters<AcpAgent['prompt']>[2]>[0]): void => {
        if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
          observedToolCalls.add(u.toolCallId);
          const rec = u as unknown as { kind?: unknown; title?: unknown; rawInput?: unknown; locations?: unknown; status?: unknown };
          const prev = toolCallRecords.get(u.toolCallId) ?? {};
          toolCallRecords.set(u.toolCallId, {
            kind: rec.kind !== undefined ? rec.kind : prev.kind,
            title: rec.title !== undefined ? rec.title : prev.title,
            rawInput: rec.rawInput !== undefined ? rec.rawInput : prev.rawInput,
            locations: rec.locations !== undefined ? rec.locations : prev.locations,
            status: rec.status !== undefined ? rec.status : prev.status,
          });
        }
        if (u.sessionUpdate === 'agent_message_chunk') {
          const c = u.content;
          if (c.type === 'text' && c.text) text += c.text;
        }
      };
      const preamble = backend === 'agy' ? TOOL_REVIEW_PREAMBLE + AGY_REVIEW_PREAMBLE : TOOL_REVIEW_PREAMBLE;
      const promptAttempt = agent.prompt(sid, [{ type: 'text', text: preamble + prompt }, ...imageBlocks], onUpdate)
        // REVIEW-MIX-GEMINI-ACP (06:04 live): agy ends its turn with no text after a refused shell command — ask once more,
        //   same session, for the review from what it already has.
        .then(async (r) => {
          if (backend !== 'agy' || text.trim() || denied === 0) return r;
          debug.log('acp-review', 'empty-after-deny', { backend, denied });
          return agent!.prompt(sid, [{ type: 'text', text: AGY_EMPTY_AFTER_DENY }], onUpdate);
        });
      // Do not rely on cancel causing prompt() to settle: a stalled ACP child may never answer it.
      const promptResult = await Promise.race([promptAttempt, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Commit the timeout before cancel can settle prompt with a partial response.
          reject(new Error(backend === 'grok'
            ? `${GROK_ACP_REVIEW_TIMEOUT} ${timeoutMs}ms·툴콜 ${observedToolCalls.size}`
            // ACP-NATIVE-LLM — count the tool calls the agent ran (session updates), not the permissions we granted:
            //   agy runs read tools without asking, so `allowed` read 0 on a turn with 183 tool calls (#42146).
            : `ACP 리뷰 타임아웃(${timeoutMs}ms·툴콜 ${observedToolCalls.size}·허가 ${allowed}·거부 ${denied})`));
          void agent!.cancel(sid).catch(() => { /* noop */ });
        }, timeoutMs);
      })]);
      // REVIEW-POOL-NO-VERDICT (12-13 measured: claude-acp 52 turns in 24h ended `stopReason=error` with 0 chars → returned '' → folded
      //   into «no-verdict-line», a PR-content failure that is charged to the PR's retries and never to the reviewer's health). A turn
      //   the agent itself ended with a non-`end_turn` stop and no text is the reviewer's failure — name it so the failure streak and
      //   the fallback see it.
      const stop = (promptResult as { stopReason?: unknown } | undefined)?.stopReason;
      if (!text.trim() && typeof stop === 'string' && stop !== 'end_turn') {
        throw new Error(`${ACP_REVIEW_STOP_PREFIX}${stop}: ${backend} ended the turn with no text (tool calls ${observedToolCalls.size})`);
      }
      // #38337 — the session's own report of the model that answered (claude: `model` config option), read
      //   before stop() releases the session; the picked alias is the runner's confirmation when no state is kept.
      try {
        const sessionModel = sessionId ? agent.getSessionModels?.(sessionId)?.currentModelId?.trim() : undefined;
        // Some ACP backends keep the sentinel `default` in session state even after
        // selectSessionModel succeeds. Prefer the model ID returned by that selection.
        respondedModel = sessionModel && sessionModel.toLowerCase() !== 'default' ? sessionModel : pickedModelId;
      }
      catch { respondedModel = pickedModelId; }
    } catch (e) {
      const message = (e as Error).message;
      const handshakeTimeout = message.startsWith('ACP handshake timeout (');
      const failure = backend === 'grok' && handshakeTimeout
        ? new Error(`${GROK_ACP_REVIEW_TIMEOUT} ${message}`)
        : backend === 'claude' && /^(?:ACP_BIN_BLOCKED\((?:configured-|binary-)(?:missing|not-executable)\)|acp spawn failed:.*\b(?:ENOENT|EACCES)\b)/u.test(message)
          ? new Error(`reviewer-bin-missing: ${message}`, { cause: e })
          : e;
      const timeout = message.startsWith(GROK_ACP_REVIEW_TIMEOUT) || message.startsWith('ACP 리뷰 타임아웃(') || handshakeTimeout;
      debug.log('acp-review', 'error', {
        backend, provider: backend, model: opts.model ?? '(default)', message: (failure as Error).message,
        phase, elapsedMs: Date.now() - startedAt, phaseElapsedMs: Date.now() - phaseStartedAt,
        toolCalls: observedToolCalls.size, allowed, denied, ...(timeout ? { classification: phase === 'prompt' && observedToolCalls.size === 0 ? 'pre-tool-timeout' : 'acp-timeout' } : {}),
      }, { level: 'error' });
      throw failure;
    } finally {
      if (timer) clearTimeout(timer);
      // Both paths are review-owned: injected agents retain their direct
      // cleanup seam, while the per-review manager releases its agents and
      // process hooks. An injected agent is external to the manager.
      try {
        if (directAgent) await agent?.stop();
        else await reviewManager!.dispose();
      } catch (e) {
        debug.log('acp-review', 'stop-fail', { backend, message: (e as Error).message }, { level: 'error' });
      }
    }
    debug.log('acp-review', 'done', { backend, chars: text.length, toolCalls: observedToolCalls.size, allowed, denied, respondedModel: respondedModel ?? null });
    try { opts.onSession?.(sessionId); } catch { /* observation only */ }
    try { opts.onResolved?.(`acp:${backend}`, respondedModel); } catch { /* observation seam must not fail a completed review */ }
    try {
      const opened = new Set<string>(approvedPermissionPaths);
      for (const entry of toolCallRecords.values()) {
        for (const path of extractOpenedFilePathsFromToolCall(entry, opts.cwd)) opened.add(path);
      }
      opts.onOpenedFiles?.([...opened]);
    } catch { /* observation seam must not fail a completed review */ }
    return text;
  };
  return async (prompt, images) => {
    const reviewer: Reviewer = opts.backend ? { backend: opts.backend, account: opts.account } : defaultReviewer(undefined, opts.door);
    const run = () => review(reviewer.backend, prompt, images);
    return opts.createAgent && !opts.door ? run() : withReviewAccount(reviewer, run, opts.door);
  };
}

/**
 * ⭐⭐ 지연 로드 ACP 리뷰 심 — **이 래퍼가 `#7486` 의 범인이었다.**
 *
 * 리더·심·전송층을 다 고친 «뒤에도» `acp-review images` 관측이 **0** 이었고, 원인은 여기서
 * 두 번째 인자를 «떨어뜨린» 것이었다. 그때 이 코드는 `index.ts` 안의 **익명 화살표**라
 * 테스트가 닿지 않았다 — 그래서 회귀를 막을 자리가 «없었다**(리뷰 must-fix).
 *
 * ⇒ 이름을 주고 뽑았다. `load` 를 주입 seam 으로 둬 실제 동적 import 없이 인자 보존을 잰다.
 */
export function makeLazyAcpReviewLLM(
  opts: AcpReviewerOpts,
  load: () => Promise<(o: AcpReviewerOpts) => (prompt: string, images?: readonly ReviewImage[]) => Promise<string>>
    = async () => (await import('./acp-reviewer.js')).makeAcpReviewLLM,
): (prompt: string, images?: readonly ReviewImage[]) => Promise<string> {
  let inner: ((prompt: string, images?: readonly ReviewImage[]) => Promise<string>) | null = null;
  return async (prompt, images) => {
    if (!inner) inner = (await load())(opts);
    // ⛔ `images` 를 반드시 그대로 넘긴다. 여기서 떨어뜨리면 위아래가 다 이미지를 날라도 소용없다.
    return inner(prompt, images);
  };
}
