// ── 리뷰 프로바이더 폴백 (대표 2026-08-19) ─────────────────────────────────────
//
// 대표 지시: *"과부하시에 그럼 grok review 나 claude review 로 도는 로직도 만들 필요가 있겠네요.
//          기본 codex review 말고요"*
//
// 🚨 왜 필요한가(🅢 실측 · `#10069`):
//   ```
//   merge-decision  autoMerge=true · reviewed=false · verdict="pass" · decision="hitl"
//                   reason="no-real-review" · requiredEvidence=3 · coveredEvidence=***3***
//   provider-error  provider="openai-codex"
//                   message="Codex API error: ***Our servers are currently overloaded.***"
//   ```
//   ⇒ 🔑 ***증거는 3/3 다 덮였고 자식 잘못도 아니다.*** 제공자 과부하로 리뷰가 «안 돌았을» 뿐인데
//     PR 이 draft 로 «조용히» 남았다.
//
// ⛔⭐⭐ **기존 폴백 체인(`DEFAULT_FALLBACK_CHAIN`)과 «다른 축»이다 — 섞지 않는다.**
//   그 자는 「쓸 «계정»이 남았나」(쿼터)를 보고, 이 자는 「그 «제공자»가 지금 살아 있나」(가용성)를 본다.
//   📏 실측이 그 분리를 뒷받침한다: 폴백 판정 전수 493 중 `action=grok` ***0건*** —
//     쿼터 축은 과부하에 «반응하지 않는다».
import { resolveModelAlias } from '../intelligence-map/model-alias.js';
import { getProvider, inferProviderFromModel, resolveReviewModelAlias, type LLMProvider } from '../llm.js';
import { acpLlmProviderForModel } from '../llm/acp-llm/route.js';
import { spawnSync } from 'node:child_process';
import { claudeBackend, resolveBackendSpawn } from '../agent-mission/backends.js';
import { checkClaudeSubscription } from '../agent-mission/claude-subscription.js';
import { getAcpBackend, type AcpBackendSpec } from '../acp/backend-registry.js';
import { resolveAcpBinPath, type AcpBinResolution } from '../acp/client.js';
import type { SubscriptionReviewerSpec } from '../user-config/types.js';
import { debug } from '../debug/log.js';

export interface TeamclaudeSubscriptionProbe {
  subscribed: boolean;
  usedPercent?: number;
  reason: string;
}

/**
 * Read `teamclaude status --json`. The human `teamclaude status` text names neither "subscription" nor a
 * "usage: N%" label, so the text probe failed on every review (10-10 · mbp 0/0). Accounts are subscription
 * (oauth) accounts; quota buckets `unified5h`/`unified7d` are utilization ratios 0-1 (teamclaude
 * `account-manager.js`). Returns undefined when stdout is not that JSON, so an old teamclaude falls back to text.
 */
export function parseTeamclaudeStatusJson(stdout: string): TeamclaudeSubscriptionProbe | undefined {
  let doc: unknown;
  try { doc = JSON.parse(stdout); } catch { return undefined; }
  if (!doc || typeof doc !== 'object' || !Array.isArray((doc as { accounts?: unknown }).accounts)) return undefined;
  const root = doc as { accounts: unknown[]; currentAccount?: unknown; currentAccounts?: unknown };
  // Every account must carry the string `type`/`status` this parser reads; another schema is "not this JSON".
  if (!root.accounts.every((a) => a && typeof a === 'object'
    && typeof (a as { type?: unknown }).type === 'string' && typeof (a as { status?: unknown }).status === 'string'
    && typeof (a as { disabled?: unknown }).disabled === 'boolean')) return undefined;
  const current = typeof root.currentAccount === 'string' ? root.currentAccount
    : root.currentAccounts && typeof root.currentAccounts === 'object'
      && typeof (root.currentAccounts as Record<string, unknown>).anthropic === 'string'
      ? (root.currentAccounts as Record<string, string>).anthropic : undefined;
  type Account = { name?: unknown; type?: unknown; status?: unknown; disabled?: unknown; quota?: Record<string, unknown> | null };
  const usable = (root.accounts as Account[]).filter((a) => a && typeof a === 'object'
    && a.type === 'oauth' && a.status === 'active' && a.disabled !== true);
  if (usable.length === 0) return { subscribed: false, reason: 'no-active-oauth-account' };
  const ratio = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined;
  // A bucket that is null was reset or not yet seen: teamclaude nulls `unified5h`/`unified7d` when their window
  // expires (`_clearExpiredQuotas`), so the other measured bucket still gates. A present but invalid value
  // (non-number, outside 0-1) or a missing key is not a measurement and fails closed. Both null is unmeasured.
  const usedOf = (account: Account) => {
    // A missing key (or no quota object) is not a reset: it stays unmeasured.
    const raw = [account.quota?.unified5h, account.quota?.unified7d].filter((v) => v !== null);
    const measured = raw.map(ratio);
    if (measured.length === 0 || measured.some((v) => v === undefined)) return undefined;
    return Math.max(...(measured as number[])) * 100;
  };
  // The usage that gates the review is the routed account's. The current account is the one the proxy routes to;
  // without a usable current account, every usable account must be measured and the highest one counts.
  const routed = usable.find((a) => a.name === current);
  if (routed) {
    const used = usedOf(routed);
    return used === undefined ? { subscribed: true, reason: 'quota-unmeasured' } : { subscribed: true, usedPercent: used, reason: 'current-account' };
  }
  const all = usable.map(usedOf);
  if (all.some((v) => v === undefined)) return { subscribed: true, reason: 'quota-unmeasured' };
  return { subscribed: true, usedPercent: Math.max(...(all as number[])), reason: 'max-active-account' };
}

export type AcpBinBlockedKind = 'binary-missing' | 'binary-not-executable';

export interface SubscriptionReviewerDeps {
  /** Returns measured Claude subscription usage; unknown usage fails closed. */
  usedPercent?: () => number | undefined;
  checkSubscription?: (env: Record<string, string>) => boolean;
  runStatus?: (command: string, args: string[], env: Record<string, string>) => { status: number | null; stdout?: string | Buffer | null };
  /** ACP-BIN-RESOLVE: injectable binary resolver (defaults to `resolveAcpBinPath`). */
  resolveBin?: (spec: AcpBackendSpec, env: Readonly<Record<string, string | undefined>>) => AcpBinResolution;
  /** Working directory for `node_modules/.bin` lookup. */
  cwd?: string;
}

/**
 * The runner and the subscription probe share the PTY backend's billing-env scrub.
 * ⛔ The child must speak ACP: `teamclaude run` / `claude` start the interactive CLI, which never answers the ACP
 * handshake (10-10 measured: the review hung with no timeout). Both executors therefore run the ACP adapter
 * (`claude-agent-acp`); `cct` routes it through the teamclaude proxy by its base URL (`teamclaude env --no-mitm`).
 */
export function subscriptionReviewerSpawn(spec: SubscriptionReviewerSpec, env: NodeJS.ProcessEnv = process.env, proxyBaseUrl?: string): {
  command: string; args: string[]; env: Record<string, string>; backendSpec: AcpBackendSpec;
} {
  const executor = spec.executor ?? 'cct';
  const { env: scrubbed } = resolveBackendSpawn(claudeBackend, env);
  const cleanEnv = executor === 'cct' && proxyBaseUrl ? { ...scrubbed, ANTHROPIC_BASE_URL: proxyBaseUrl } : scrubbed;
  const backendSpec = getAcpBackend('claude');
  return { command: backendSpec.command, args: [...backendSpec.args], env: cleanEnv, backendSpec };
}

/** `teamclaude env --no-mitm` prints `export ANTHROPIC_BASE_URL=…`; only that line is read (never the proxy key). */
export function parseTeamclaudeBaseUrl(stdout: string): string | undefined {
  const match = stdout.match(/^\s*export\s+ANTHROPIC_BASE_URL=["']?(https?:\/\/[^\s"']+)["']?\s*$/m);
  return match?.[1];
}

export interface TeamclaudeReviewRoute {
  /** Present only when teamclaude printed its proxy base URL: the cct ACP spawn (billing scrub ⊕ base-url). */
  spawn?: ReturnType<typeof subscriptionReviewerSpawn>;
  reason: 'teamclaude-base-url' | 'teamclaude-no-base-url' | 'teamclaude-unavailable' | 'teamclaude-proxy-down' | 'account-home-pinned';
  exit?: number | null;
}

/**
 * ACP-REVIEW-VIA-TEAMCLAUDE (0.2.35): the explicit `--acp-backend claude` review reuses the cct route of the
 * subscription lane — `teamclaude env --no-mitm` → base URL → `subscriptionReviewerSpawn` — without the quota gate
 * (an explicit flag is the operator's choice). teamclaude missing or silent = no spawn; the caller keeps its prior path.
 */
export function resolveTeamclaudeReviewRoute(
  env: NodeJS.ProcessEnv = process.env,
  runStatus: NonNullable<SubscriptionReviewerDeps['runStatus']> = (command, args, cleanEnv) =>
    spawnSync(command, args, { env: { ...cleanEnv, NODE_ENV: process.env.NODE_ENV }, encoding: 'utf8', timeout: 5_000 }),
): TeamclaudeReviewRoute {
  const spec: SubscriptionReviewerSpec = { provider: 'claude-acp', executor: 'cct' };
  // REVIEW-MIX-CLAUDE-ACP-HALF: the review mix chose a named Claude account home — the review runs on that login, not the proxy pool.
  // A placed review's account (default included · its CLAUDE_CONFIG_DIR is unset) is a direct login too.
  if (env.CLAUDE_CONFIG_DIR || env.ELANOUS_REVIEW_CLAUDE_ACCOUNT) return { reason: 'account-home-pinned' };
  try {
    const proxy = runStatus('teamclaude', ['env', '--no-mitm'], subscriptionReviewerSpawn(spec, env).env);
    // Bun reports a missing binary as `status: undefined` (Node: null) — both mean «no teamclaude here».
    if (proxy.status == null) return { reason: 'teamclaude-unavailable' };
    const baseUrl = proxy.status === 0 ? parseTeamclaudeBaseUrl(String(proxy.stdout ?? '')) : undefined;
    if (!baseUrl) return { reason: 'teamclaude-no-base-url', exit: proxy.status };
    // `env` prints the base URL even when the proxy server is not running (11-30 08:1x measured: every Claude ACP review then died
    // with ECONNREFUSED after 170 s). A base URL counts only while `teamclaude status --json` answers; down → the direct login.
    const alive = runStatus('teamclaude', ['status', '--json'], subscriptionReviewerSpawn(spec, env).env);
    if (alive.status !== 0) return { reason: 'teamclaude-proxy-down', exit: alive.status };
    return { spawn: subscriptionReviewerSpawn(spec, env, baseUrl), reason: 'teamclaude-base-url' };
  } catch {
    return { reason: 'teamclaude-unavailable' };
  }
}

/** Guard the ACP review before spawning. An unmeasured quota or missing/non-executable binary fails closed as blocked. */
export function subscriptionReviewerAvailability(
  spec: SubscriptionReviewerSpec,
  cap: number,
  env: NodeJS.ProcessEnv = process.env,
  deps: SubscriptionReviewerDeps = {},
): {
  spawn?: ReturnType<typeof subscriptionReviewerSpawn> & { resolvedCommand?: string; binResolution?: AcpBinResolution };
  blocked?: AcpBinBlockedKind;
  reason?: string;
} {
  const spawn = subscriptionReviewerSpawn(spec, env);
  const bin = deps.resolveBin
    ? deps.resolveBin(spawn.backendSpec, spawn.env)
    : resolveAcpBinPath(spawn.backendSpec, { env: spawn.env, cwd: deps.cwd });
  if (!bin.ok) {
    const blocked: AcpBinBlockedKind = bin.status === 'binary-not-executable' || bin.status === 'configured-not-executable'
      ? 'binary-not-executable'
      : 'binary-missing';
    debug.log('self-dev.reviewer', 'acp-bin-blocked', { backend: spawn.backendSpec.id, blocked, status: bin.status });
    return { blocked, reason: `blocked(${blocked}): ${bin.detail ?? spawn.command}` };
  }
  const executor = spec.executor ?? 'cct';
  const runStatus = deps.runStatus ?? ((command: string, args: string[], cleanEnv: Record<string, string>) =>
    spawnSync(command, args, { env: { ...cleanEnv, NODE_ENV: process.env.NODE_ENV }, encoding: 'utf8', timeout: 5_000 }));
  // One `--json` read serves both questions; the text regexes stay only for a teamclaude without `--json`.
  let jsonProbe: TeamclaudeSubscriptionProbe | null | undefined;
  const readJsonProbe = (cleanEnv: Record<string, string>) => {
    if (jsonProbe !== undefined) return jsonProbe ?? undefined;
    const result = runStatus('teamclaude', ['status', '--json'], cleanEnv);
    jsonProbe = result.status === 0 ? parseTeamclaudeStatusJson(String(result.stdout ?? '')) ?? null : null;
    if (jsonProbe) debug.log('self-dev.reviewer', 'subscription-probe', { source: 'json', ...jsonProbe });
    return jsonProbe ?? undefined;
  };
  // Old teamclaude: one text read answers both questions and is logged once with both values.
  let textProbe: { subscribed: boolean; usedPercent?: number } | undefined;
  const readTextProbe = (cleanEnv: Record<string, string>) => {
    if (textProbe) return textProbe;
    const status = runStatus('teamclaude', ['status'], cleanEnv);
    const out = String(status.stdout ?? '');
    const ok = status.status === 0;
    // Only a named usage percentage is accepted; a random percentage in status is not quota evidence.
    const match = ok ? out.match(/(?:usage|used)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%/i) : null;
    textProbe = {
      subscribed: ok && /(?:subscription|claude\.ai|claude\s+(?:max|pro))/i.test(out)
        && !/(?:logged\s*out|not\s+logged\s+in|api[_ -]?key|not\s+authenticated)/i.test(out),
      usedPercent: match ? Number(match[1]) : undefined,
    };
    debug.log('self-dev.reviewer', 'subscription-probe', { source: 'text', ...textProbe,
      reason: ok ? 'text-read' : `exit-${status.status}` });
    return textProbe;
  };
  const usedPercent = deps.usedPercent ?? (() => {
    const probe = executor === 'cct' ? readJsonProbe(spawn.env) : undefined;
    return probe ? probe.usedPercent : readTextProbe(spawn.env).usedPercent;
  });
  try {
    const subscribed = deps.checkSubscription ?? ((cleanEnv: Record<string, string>) => {
      if (executor === 'cc') return checkClaudeSubscription({ env: cleanEnv }).ok;
      const probe = readJsonProbe(cleanEnv);
      return probe ? probe.subscribed : readTextProbe(cleanEnv).subscribed;
    });
    if (!subscribed(spawn.env)) return { reason: `${executor} subscription check failed` };
    const used = usedPercent();
    if (!Number.isFinite(cap) || cap < 0 || cap > 100 || used === undefined
      || !Number.isFinite(used) || used < 0 || used >= cap) return { reason: `Claude subscription usage unavailable or at harness cap (${cap}%)` };
    // LLM-CURVE-BYPASS-PATHS: below the harness cap the usage curve can already have turned the Claude payer off.
    if ((require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js')).curveFactorFor('claude', used) <= 0) {
      return { reason: `Claude subscription ${used}% used — usage curve ×0 (mix.yaml usage_curve)` };
    }
    if (executor === 'cc') return { spawn: { ...spawn, resolvedCommand: bin.path, binResolution: bin } };
    const proxy = runStatus('teamclaude', ['env', '--no-mitm'], spawn.env);
    const baseUrl = proxy.status === 0 ? parseTeamclaudeBaseUrl(String(proxy.stdout ?? '')) : undefined;
    debug.log('self-dev.reviewer', 'proxy-base-url', { found: baseUrl !== undefined, exit: proxy.status });
    if (!baseUrl) return { reason: 'cct proxy base URL unavailable' };
    return { spawn: { ...subscriptionReviewerSpawn(spec, env, baseUrl), resolvedCommand: bin.path, binResolution: bin } };
  } catch {
    return { reason: `${executor} subscription check failed` };
  }
}

/** Keep a single notice attached to the actual default review result; never treat an unreviewed empty fallback as success. */
export async function runSubscriptionReviewer(
  spec: SubscriptionReviewerSpec | undefined,
  cap: number,
  prompt: string,
  defaultReview: (prompt: string) => Promise<string>,
  acpReview: (prompt: string, spawn: ReturnType<typeof subscriptionReviewerSpawn>) => Promise<string>,
  env: NodeJS.ProcessEnv = process.env,
  deps: SubscriptionReviewerDeps = {},
): Promise<string> {
  if (!spec) return defaultReview(prompt);
  const availability = subscriptionReviewerAvailability(spec, cap, env, deps);
  let acpFailureReason: string | undefined;
  if (availability.spawn) {
    try {
      const text = await acpReview(prompt, availability.spawn);
      if (text.trim()) return text;
      debug.log('self-dev.reviewer', 'acp-review-failed', { reason: 'acp-empty-review' });
    } catch (e) {
      // ACP failure is not a completed review; the worst case stays the default reviewer.
      // Only a reason code: the raw message may carry account or proxy details.
      const message = e instanceof Error ? e.message : String(e);
      const classified = classifyReviewProviderFailure(message);
      if (classified === 'binary-missing' || classified === 'binary-not-executable') {
        acpFailureReason = `blocked(${classified}): ACP binary unavailable`;
        debug.log('self-dev.reviewer', 'acp-review-failed', { reason: classified });
      } else {
        debug.log('self-dev.reviewer', 'acp-review-failed', {
          reason: /handshake timeout/i.test(message) ? 'acp-handshake-timeout' : 'acp-error' });
      }
    }
  }
  const reason = availability.reason ?? acpFailureReason ?? 'ACP review failed';
  const fallbackText = await defaultReview(prompt);
  if (!fallbackText.trim()) {
    throw new Error(`review blocked (${reason}): fallback reviewer returned empty review`);
  }
  return `${fallbackText}\n[reviewer fallback: ${reason}; default reviewer used]`;
}

export type ReviewFailureReason =
  | 'credentials-unavailable'
  | 'binary-missing'
  | 'binary-not-executable'
  | 'overloaded'
  | 'rate-limited'
  | 'server-error'
  | 'timeout'
  | 'model-provider-mismatch'
  | 'unknown-model-provider'
  | 'other';

export type ReviewFallbackReason = Extract<ReviewFailureReason, 'credentials-unavailable' | 'binary-missing' | 'binary-not-executable' | 'overloaded' | 'rate-limited' | 'server-error' | 'timeout'>;

/** 실패 사유는 집계 가능한 유한 값으로 남긴다. */
export function classifyReviewProviderFailure(message: string): ReviewFailureReason {
  const m = message.toLowerCase();
  // ACP-BIN-RESOLVE: distinguish missing binary vs non-executable binary as explicit blocked reasons.
  if (m.includes('binary-not-executable')
    || m.includes('configured-not-executable')
    || /\beacces\b/.test(m)
    || /(?:acp|binary|command).{0,40}not\s+executable/.test(m)
    || /spawn.{0,40}permission\s+denied/.test(m)) return 'binary-not-executable';
  if (m.includes('binary-missing')
    || m.includes('configured-missing')
    || (/\benoent\b/.test(m) && /(?:acp|spawn|claude-agent-acp|binary)/.test(m))) return 'binary-missing';
  // Credential absence is provider-local: move to the next configured provider, then let the caller
  // preserve its current artifact if every configured provider is keyless.
  if ((m.includes('unavailable') && /(api[\s_-]*key|credentials?)/.test(m))
    || /configure\s+(?:an?\s+)?api[\s_-]*key/.test(m)
    || /(?:missing|no)\s+(?:provider\s+)?(?:api[\s_-]*)?key\b/.test(m)
    || /credentials?\s+(?:are\s+)?unavailable/.test(m)) return 'credentials-unavailable';
  // ⭐ 실물 문면을 먼저 둔다 — `#10069` 가 낸 그 문장이다.
  if (m.includes('overloaded') || m.includes('server_overloaded')) return 'overloaded';
  if (m.includes('rate limit') || m.includes('rate_limit') || m.includes('429') || /insufficient[_ -]quota|credit.{0,30}(?:exhaust|insufficient|deplet)/.test(m)) return 'rate-limited';
  if (/\b5\d\d\b/.test(m) || m.includes('internal server error') || m.includes('bad gateway')) return 'server-error';
  if (m.includes('timed out') || m.includes('timeout') || m.includes('etimedout')) return 'timeout';
  if (m.includes('model is not supported') || m.includes('model') && m.includes('provider')) return 'model-provider-mismatch';
  return 'other';
}

function isReviewFallbackReason(reason: ReviewFailureReason): reason is ReviewFallbackReason {
  return reason === 'credentials-unavailable'
    || reason === 'binary-missing'
    || reason === 'binary-not-executable'
    || reason === 'overloaded'
    || reason === 'rate-limited'
    || reason === 'server-error'
    || reason === 'timeout';
}

export interface ReviewProviderAttempt {
  /** 이 시도가 쓸 모델. */
  readonly model: string;
  /** 이 모델을 호스팅하는 제공자. `undefined`면 시도를 호출하지 않는다. */
  readonly provider?: LLMProvider;
  /** 관측·산출에 쓰는 라벨(모델 이름이 길어 사람이 못 읽는 것을 막는다). */
  readonly label: string;
}

export interface ReviewProviderCandidateSkip {
  readonly label: string;
  readonly model: string;
  readonly provider?: string;
  readonly why: 'model-unknown' | 'provider-mismatch' | 'provider-unresolved' | 'provider-not-allowed' | 'no-credential' | 'availability-check-failed' | 'quota-threshold' | 'quota-unmeasured' | 'binary-missing' | 'binary-not-executable';
}

export interface ReviewProviderAttemptPlan {
  readonly attempts: ReviewProviderAttempt[];
  readonly skipped: ReviewProviderCandidateSkip[];
}

/**
 * ⛔⭐⭐⭐ **시도 순서는 «순수»하게 정한다** — 실제 호출은 호출자가 한다(테스트 가능성).
 *
 * ⭐ 기본 순서의 근거:
 *   ① 기본 리뷰 모델(현재 codex 계열) — 종전 동작을 «그대로» 유지한다
 *   ② `grok`  — 별도 구독/과금 경로라 codex 과부하와 «상관이 낮다»
 *   ③ `claude` — 세 번째 독립 제공자
 * ⛔ 같은 제공자로 «재시도만» 하지 않는다 — 과부하는 재시도로 안 풀린다(그래서 폴백이다).
 * ⛔ 목록을 여기 «박지 않는다» — 호출자가 config 로 준다. 이 함수는 «순서와 중복 제거»만 한다.
 */
export function buildReviewProviderAttempts(
  primary: ReviewProviderAttempt,
  fallbacks: readonly ReviewProviderAttempt[],
): ReviewProviderAttempt[] {
  return planReviewProviderAttempts(primary, fallbacks).attempts;
}

/** Resolve the review chain and, in Pod-only mode, remove providers with no usable local credentials. */
export function planReviewProviderAttempts(
  primary: ReviewProviderAttempt,
  fallbacks: readonly ReviewProviderAttempt[],
  options: { skipUnavailableProviders?: boolean; allowedProviderNames?: readonly string[]; isAvailable?: (provider: LLMProvider) => boolean } = {},
): ReviewProviderAttemptPlan {
  const model = resolveReviewModelAlias(primary.model);
  // GLM must not be invoked as a reviewer, including when selected explicitly.
  if (/(?:^|[/:])glm(?:[-_.\d]|$)/i.test(model)) {
    throw new Error(`review fallback: GLM review is prohibited (${model})`);
  }
  const inferred = inferProviderFromModel(model);
  const supported = Boolean(inferred && (inferred !== 'local' || model.startsWith('local:') || model.startsWith('local-llm:')));
  let selectedProvider: LLMProvider | undefined;
  let primaryWhy: ReviewProviderCandidateSkip['why'] | undefined;
  // ACP-PARITY-MODEL-REFS: `claude:<model>` / `agy:<model>` reviews on that subscription CLI (getProvider routes the ref).
  const acpReviewer = acpLlmProviderForModel(model);
  if (acpReviewer) {
    selectedProvider = acpReviewer;
  } else if (supported) {
    // Keep an explicitly routed provider when it agrees with the model family.
    // `getProvider('gpt-6…')` intentionally preserves the legacy OpenAI API route,
    // while Pod reviews pin the same model family to the Codex subscription.
    const provider = primary.provider?.name === inferred ? primary.provider : getProvider(model);
    if (!primary.provider || primary.provider.name === provider.name) selectedProvider = primary.provider ?? provider;
    else primaryWhy = 'provider-mismatch';
  } else {
    primaryWhy = 'model-unknown';
  }
  const skipped: ReviewProviderCandidateSkip[] = [];
  const allowedProviders = options.allowedProviderNames ? new Set(options.allowedProviderNames) : undefined;
  if (selectedProvider && allowedProviders && !allowedProviders.has(selectedProvider.name)) {
    skipped.push({ label: primary.label, model, provider: selectedProvider.name, why: 'provider-not-allowed' });
    primaryWhy = 'provider-not-allowed';
    selectedProvider = undefined;
  }
  const isAvailable = options.isAvailable ?? ((provider: LLMProvider) => provider.available());
  const isPodCredentialUnavailable = (attempt: ReviewProviderAttempt, provider: LLMProvider): boolean => {
    if (!options.skipUnavailableProviders) return false;
    try {
      if (isAvailable(provider)) return false;
      skipped.push({ label: attempt.label, model: attempt.model, provider: provider.name, why: 'no-credential' });
      if (attempt === primary) primaryWhy = 'no-credential';
      return true;
    } catch {
      skipped.push({ label: attempt.label, model: attempt.model, provider: provider.name, why: 'availability-check-failed' });
      if (attempt === primary) primaryWhy = 'availability-check-failed';
      return true;
    }
  };
  if (selectedProvider && isPodCredentialUnavailable(primary, selectedProvider)) selectedProvider = undefined;
  if (!selectedProvider && options.skipUnavailableProviders && !skipped.some((candidate) => candidate.label === primary.label)) {
    skipped.push({ label: primary.label, model: primary.model, ...(primary.provider ? { provider: primary.provider.name } : {}), why: primaryWhy ?? 'provider-unresolved' });
  }
  if (!selectedProvider) {
    // A malformed/ambiguous configured primary is diagnostic, not fatal: the configured/default
    // fallback attempts below still provide the review. Preserve an unresolved attempt so the
    // runner records its reason, and expose a stable event for operational diagnosis.
    try {
      debug.log('review.fallback', 'primary-unresolved', {
        model: primary.model,
        configuredProvider: primary.provider?.name ?? null,
        why: primaryWhy ?? 'provider-unresolved',
      }, { level: 'warn' });
    } catch { /* fail-soft */ }
  }
  const normalizedPrimary: ReviewProviderAttempt = {
    ...primary,
    model,
    ...(selectedProvider ? { provider: selectedProvider } : { provider: undefined }),
  };
  const out: ReviewProviderAttempt[] = selectedProvider || !options.skipUnavailableProviders ? [normalizedPrimary] : [];
  const primaryWasUnavailable = primaryWhy === 'no-credential' || primaryWhy === 'availability-check-failed';
  const seen = new Set(selectedProvider || primaryWasUnavailable || primaryWhy === 'provider-not-allowed' ? [model] : []);
  for (const f of fallbacks) {
    if (!f.model.trim()) continue;
    const fallbackModel = resolveReviewModelAlias(f.model);
    if (/(?:^|[/:])glm(?:[-_.\d]|$)/i.test(fallbackModel)) continue;
    if (seen.has(fallbackModel)) continue;
    const fallbackInference = inferProviderFromModel(fallbackModel);
    if (!fallbackInference || (fallbackInference === 'local' && !fallbackModel.startsWith('local:') && !fallbackModel.startsWith('local-llm:'))) {
      throw new Error(`review fallback: ambiguous or unsupported fallback model "${f.model}"`);
    }
    const fallbackProvider = f.provider?.name === fallbackInference ? f.provider : getProvider(fallbackModel);
    if (f.provider && f.provider.name !== fallbackProvider.name) {
      throw new Error(`review fallback: unsupported provider "${f.provider.name}" for model "${fallbackModel}"`);
    }
    if (normalizedPrimary.provider && (f.provider ?? fallbackProvider).name === normalizedPrimary.provider.name) continue;
    seen.add(fallbackModel);
    const selectedFallbackProvider = f.provider ?? fallbackProvider;
    if (allowedProviders && !allowedProviders.has(selectedFallbackProvider.name)) {
      skipped.push({ label: f.label, model: fallbackModel, provider: selectedFallbackProvider.name, why: 'provider-not-allowed' });
      seen.add(fallbackModel);
      continue;
    }
    const normalizedFallback = f.model === fallbackModel && f.provider === selectedFallbackProvider
      ? f : { ...f, model: fallbackModel, provider: selectedFallbackProvider };
    if (!isPodCredentialUnavailable(normalizedFallback, selectedFallbackProvider)) out.push(normalizedFallback);
  }
  return { attempts: out, skipped };
}

/** GLM review is prohibited (대표) — the same test the planner and runner enforce. */
export function isGlmReviewModel(model: string): boolean {
  return /(?:^|[/:])glm(?:[-_.\d]|$)/i.test(resolveReviewModelAlias(model));
}

/**
 * REVIEW-GLM-INHERITED-SKIP (12-07) — a child harness whose hand runs on GLM inherits GLM as the review role, and the planner
 * then threw «GLM review is prohibited» before the run even started: 24 fleet goals died that way and each held a host for an
 * hour as an «infra» failure. GLM still never reviews — the review simply moves to the first configured non-GLM fallback,
 * else Terra (대표 chain terra → claude → grok). Returns undefined when the model is not GLM.
 */
export function replacementForGlmReviewer(model: string, configuredFallbacks: readonly string[]): string | undefined {
  if (!isGlmReviewModel(model)) return undefined;
  return configuredFallbacks.find((m) => !isGlmReviewModel(m)) ?? resolveModelAlias('terra')!;
}

/** `no-usable-provider:` error that also carries the structured skips (provider names + fixed reason codes only). */
export class NoUsableReviewProviderError extends Error {
  constructor(message: string, readonly skipped: readonly ReviewProviderCandidateSkip[]) { super(message); this.name = 'Error'; }
}

export function noUsableReviewProviderError(skipped: readonly ReviewProviderCandidateSkip[]): NoUsableReviewProviderError {
  const reasons = skipped.length
    ? skipped.map((candidate) => `${candidate.provider ?? 'unknown'}(${candidate.model})=${candidate.why}`).join(', ')
    : 'no candidates configured';
  return new NoUsableReviewProviderError(`no-usable-provider: ${reasons}`, skipped);
}

/** A distinct provider is available even when the optional config list is empty. */
export function defaultReviewFallbackModel(primaryProvider?: string): string {
  // `claude` is a family label, not a model alias; use the canonical Opus alias for the Claude lane.
  return resolveModelAlias(primaryProvider === 'grok' ? 'opus' : 'grok')!;
}

export interface ReviewFallbackObservation {
  readonly attempt: number;
  readonly total: number;
  readonly label: string;
  readonly model: string;
  /** 호출자에서 건네받은 프로바이더. 기존 소비자 호환을 위해 뜻을 유지한다. */
  readonly provider?: string;
  /** 스트리밍 호환성 해석 뒤 실제 호출에 사용한 프로바이더. 알 수 없으면 생략한다. */
  readonly resolvedProvider?: string;
  /** 직전 시도가 «왜» 넘어갔나. 첫 시도면 `undefined`. */
  readonly afterReason?: ReviewFailureReason;
  /** 실패 원문. 집계 키는 `afterReason`이며 이 값은 진단용이다. */
  readonly errorMessage?: string;
}

/**
 * ⛔⭐ 시도들을 순서대로 돌며 «폴백 가능한 실패»에만 다음으로 넘어간다.
 *
 * ⛔ 다음 넷을 «지키는» 것이 이 함수의 계약이다:
 *   ① 첫 시도가 성공하면 ***종전과 완전히 동일***하다(관측 한 줄만 는다)
 *   ② 폴백 «불가능한» 오류(예: 프롬프트 오류)는 ***즉시 던진다*** — 조용히 다른 모델로 새지 않는다
 *   ③ 마지막 시도까지 실패하면 ***마지막 오류를 던진다***(첫 오류로 덮지 않는다 — 진단이 사라진다)
 *   ④ 모든 전이가 «관측»된다 — 「왜 다른 모델이 리뷰했나」를 나중에 셀 수 있어야 한다
 */
export async function runReviewWithFallback(
  attempts: readonly ReviewProviderAttempt[],
  call: (attempt: ReviewProviderAttempt, observeResolvedProvider: (provider?: string) => void) => Promise<string>,
  observe: (event: 'attempt' | 'resolved' | 'completed' | 'fallback' | 'exhausted', data: ReviewFallbackObservation) => void = () => {},
  options: {
    skipUnavailable?: (attempt: ReviewProviderAttempt) => ReviewProviderCandidateSkip | undefined;
    /** Candidates excluded during planning still belong in an all-unavailable diagnostic. */
    preSkipped?: readonly ReviewProviderCandidateSkip[];
    /** Maximum real provider calls; an availability skip does not spend this budget. */
    maxCalls?: number;
    shouldFallback?: (attempt: ReviewProviderAttempt, reason: ReviewFailureReason) => boolean;
    /** Reviews fail closed except for two Terra overloads followed by Grok. */
    terraOverloadOnly?: boolean;
  } = {},
): Promise<{ text: string; used: ReviewProviderAttempt; attemptIndex: number }> {
  if (attempts.length === 0) throw new Error('review fallback: no attempts configured');
  // Callers can invoke the runner without the planner; enforce the same prohibition here.
  for (const attempt of attempts) {
    const model = resolveReviewModelAlias(attempt.model);
    if (/(?:^|[/:])glm(?:[-_.\d]|$)/i.test(model)) {
      throw new Error(`review fallback: GLM review is prohibited (${model})`);
    }
  }
  if (options.terraOverloadOnly) {
    const primary = attempts[0]!;
    const terra = /(?:^|[/:])gpt-[\w.-]*terra$/i.test(resolveReviewModelAlias(primary.model));
    const grok = attempts.slice(1).find((a) => inferProviderFromModel(resolveReviewModelAlias(a.model)) === 'grok');
    attempts = terra ? [primary, primary, ...(grok ? [grok] : [])] : [primary];
  }
  let lastError: unknown;
  let lastReason: ReviewFailureReason | undefined;
  const unavailableAtCall: ReviewProviderCandidateSkip[] = [];
  let providerCalls = 0;
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i]!;
    const base: ReviewFallbackObservation = {
      attempt: i + 1, total: attempts.length, label: attempt.label, model: attempt.model,
      ...(attempt.provider ? { provider: attempt.provider.name } : {}),
      ...(lastReason ? { afterReason: lastReason } : {}),
    };
    try { observe('attempt', base); } catch { /* fail-soft */ }
    let unavailable: ReviewProviderCandidateSkip | undefined;
    try { unavailable = options.skipUnavailable?.(attempt); }
    catch {
      unavailable = { label: attempt.label, model: attempt.model,
        ...(attempt.provider ? { provider: attempt.provider.name } : {}), why: 'availability-check-failed' };
    }
    if (unavailable) {
      if (options.terraOverloadOnly) {
        if (lastError) throw lastError;
        throw noUsableReviewProviderError([...(options.preSkipped ?? []), unavailable]);
      }
      unavailableAtCall.push(unavailable);
      lastReason = 'credentials-unavailable';
      const errorMessage = `review provider credentials unavailable: ${unavailable.provider ?? unavailable.label}=${unavailable.why}`;
      // An availability skip is not a provider call failure. Keep the last real call error so a
      // later unavailable candidate cannot hide the diagnostic from the provider that was tried.
      const isLast = i === attempts.length - 1;
      try { observe(isLast ? 'exhausted' : 'fallback', { ...base, afterReason: lastReason, errorMessage }); } catch { /* fail-soft */ }
      continue;
    }
    if (options.maxCalls !== undefined && providerCalls >= options.maxCalls) break;
    if (!attempt.provider) {
      const reason: ReviewFailureReason = 'unknown-model-provider';
      lastReason = reason;
      const errorMessage = `review fallback: unable to infer provider for model ${attempt.model}`;
      if (options.terraOverloadOnly) throw new Error(errorMessage);
      const isLast = i === attempts.length - 1;
      try { observe(isLast ? 'exhausted' : 'fallback', { ...base, afterReason: reason, errorMessage }); } catch { /* fail-soft */ }
      continue;
    }
    providerCalls++;
    let resolvedProvider: string | undefined;
    try {
      const text = await call(attempt, (provider) => { resolvedProvider = provider; });
      if (resolvedProvider) {
        try { observe('resolved', { ...base, resolvedProvider }); } catch { /* fail-soft */ }
      }
      // Provider calls are attempts; only a non-empty artifact completes a logical review round.
      if (text.trim()) {
        try { observe('completed', { ...base, ...(resolvedProvider ? { resolvedProvider } : {}) }); } catch { /* fail-soft */ }
      }
      return { text, used: attempt, attemptIndex: i };
    } catch (error) {
      lastError = error;
      const errorMessage = error instanceof Error ? error.message : String(error);
      const reason = classifyReviewProviderFailure(errorMessage);
      const resolved = resolvedProvider ? { resolvedProvider } : {};
      // ⛔ 제공자 가용성 오류만 다음 시도로 넘긴다. 다른 실패도 유한 사유·원문을 남긴다.
      if ((options.terraOverloadOnly && (i >= 2 || reason !== 'overloaded'))
        || !isReviewFallbackReason(reason) || options.shouldFallback?.(attempt, reason) === false) {
        try { observe('exhausted', { ...base, ...resolved, afterReason: reason, errorMessage }); } catch { /* fail-soft */ }
        throw error;
      }
      lastReason = reason;
      const isLast = i === attempts.length - 1;
      try { observe(isLast ? 'exhausted' : 'fallback', { ...base, ...resolved, afterReason: reason, errorMessage }); } catch { /* fail-soft */ }
    }
  }
  if (unavailableAtCall.length === attempts.length) {
    throw noUsableReviewProviderError([...(options.preSkipped ?? []), ...unavailableAtCall]);
  }
  if (lastError) throw lastError;
  throw new Error('review fallback: no attempts with an inferred provider');
}


/**
 * ⛔⭐ **config 에서 폴백 모델 목록을 읽는다** — ⛔ 코드에 «박지 않는다».
 *
 * 📌 노브 = `llm.reviewFallbackModels` (문자열 배열 · 기본 «빈 목록»).
 * ⭐ 기본이 빈 목록인 것이 «의도»다 — 이 착지는 ***기전만 세우고 동작을 안 바꾼다***.
 *   대표 가 모델 이름을 정해 넣는 순간 켜진다(2026-08-19 지시: *"grok review 나 claude review"*).
 * ⛔ 읽기 실패는 «막지» 않는다 — 못 읽으면 폴백 없이 종전대로 돈다(fail-soft).
 */
export function reviewFallbackModelsFromConfig(
  readConfig: () => { llm?: { reviewFallbackModels?: unknown } } = () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require('../user-config.js') as typeof import('../user-config.js');
    return m.getUserConfig() as { llm?: { reviewFallbackModels?: unknown } };
  },
): string[] {
  try {
    const raw = readConfig().llm?.reviewFallbackModels;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => resolveModelAlias(v.trim())!);
  } catch {
    return [];
  }
}
