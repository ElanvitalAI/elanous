// Unified usage assembly — outside UsageStore's single-provider snapshot map.
//
// Codex: enumerate known account names, fetch each via the existing
// ProviderFetcher with CODEX_HOME on the child env only.
// Grok: this wiring has no multi-account list — 0 or 1 current-credential row.
// Claude Code (2026-10-11 CLAUDE-USAGE-WINDOW): subscription row — 5-hour window
// (credits axis) + 7-day window (subscription axis), from the OAuth usage endpoint.
// Gemini is intentionally out of this landing.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { decodeJWTPayload } from '../oauth/jwt.js';
import { createCodexFetcher, type CodexFetcherOpts } from './fetchers/codex.js';
import { createClaudeFetcher, resolveClaudeAccessToken } from './fetchers/claude.js';
import {
  fetchGrokUsage,
  GROK_SUBSCRIPTION_AXIS,
  grokUsageToSubscriptionAxis,
  grokUsageToCreditAxis,
  type GrokUsageResult,
} from '../grok/usage.js';
import { resolveGrokCredential } from '../grok/credential.js';
import { getOpenRouterApiKey } from '../config.js';
import { codexAccountLoginFile, listCodexAccountsInStore } from '../oauth/codex-account-store.js';
import { authStorePath, defaultCodexHome, inspectCodexHomePath, loadTokens } from '../oauth/store.js';
import { codexAccountReadStorePath } from '../oauth/codex-owner-mirror.js';
import { envLiteral } from '../platform/env-literal.js';
import { describeResetCreditExpiry } from './codex-reset-credit-state.js';
import { visibleWidth } from '../tui-string-width.js';
import { debug } from '../debug/log.js';
import { sharedAcpUsage } from './shared-acp-usage.js';
import { listCodexResetCredits, type CodexResetCreditsResult } from './codex-reset-credits.js';
import {
  buildZaiUsageView, fetchZaiQuota, getZaiApiKey, readZaiLedger,
  type ZaiLedgerRecord, type ZaiQuotaResult, type ZaiUsageView,
  zaiStandsBy,
} from '../llm/zai-coding-plan.js';
import type {
  AccountUsageRow,
  CodexHomeSignal,
  CreditAxis,
  RateWindow,
  ResetCreditExpiryAxis,
  SubscriptionAxis,
  UnifiedUsageReport,
  UsageSnapshot,
  WindowKind,
} from './types.js';

const GROK_ACCOUNT_NAME = 'default';

export interface UnifiedUsageDeps {
  /** Test seam — bypass live credential + network. */
  readonly fetchGrok?: () => Promise<GrokUsageResult>;
  readonly fetchGrokImpl?: typeof fetch;
  readonly grokSignal?: AbortSignal;
  readonly listCodexAccounts?: () => readonly { readonly name: string; readonly storeKey: string }[];
  /** GUARDIAN-STATE-STALE-CREDITS test seam — the per-home quota signals of a codex row (absent with an injected fetcher = none). */
  readonly codexHomeSignals?: (home: string | undefined) => readonly CodexHomeSignal[];
  /** Test seam — does the stored CODEX_HOME still exist? (default: the filesystem) */
  readonly codexHomeExists?: (home: string) => boolean;
  /** Test seam — same injection convention as listCodexAccounts. */
  readonly resolveGrokCredential?: () => unknown;
  readonly loadCodexHome?: (storeKey: string) => string | undefined;
  /** OPS-AUTH-TEST-ISOLATION: validate codexHome (/tmp or missing -> RED) even with an injected fetchCodex. */
  readonly validateCodexHome?: boolean;
  /** KEYS-PROACTIVE-REFRESH: `<home>/auth.json` text (test seam · default = the file). */
  readonly readCodexAuth?: (home: string) => string;
  readonly fetchCodex?: (opts: CodexFetcherOpts) => Promise<UsageSnapshot>;
  /** Reads a Codex account's reset credits without consuming them. */
  readonly listCodexResetCredits?: (opts: { env?: NodeJS.ProcessEnv; authFilePath?: string }) => Promise<CodexResetCreditsResult>;
  /** Configuration-owned warning horizon; undefined deliberately remains observable as unavailable. */
  readonly resetCreditExpiryWarningMs?: number;
  readonly now?: () => number;
  /** 결정 2026-09-23 — OpenRouter 선불 크레딧 조회 seam. 없으면 실키로 `/api/v1/credits`. */
  readonly openRouterKey?: () => string | undefined;
  readonly fetchOpenRouterImpl?: typeof fetch;
  /** ZAI-CODING-PLAN-PROVIDER seam — 키 «있음» 판정(값은 안 쓴다) · 공식 조회 · 원장. */
  readonly zaiKey?: () => string | undefined;
  readonly fetchZaiQuota?: () => Promise<ZaiQuotaResult>;
  readonly readZaiLedger?: () => ZaiLedgerRecord[];
  /** Claude Code OAuth 토큰 해석 심 — 없으면 조회를 안 탄다(토큰 없음 = 행 없음). */
  readonly resolveClaudeToken?: () => string | null;
  /** Claude 사용량 조회 심 — `createClaudeFetcher().fetch()` 모양. */
  readonly fetchClaude?: () => Promise<UsageSnapshot>;
  /** 캐시 «아래»의 원 조회 심 — 주면 15분/5분 캐시를 거친다(`fetchClaude` 는 캐시를 우회한다). */
  readonly fetchClaudeUncached?: () => Promise<UsageSnapshot>;
  /** ACP-PARITY-METERING — the subscription windows a vendor CLI reports (`agy -p /usage` · `claude -p /usage`).
   *  Absent = the real CLI when it is installed (never in the test runtime). */
  readonly readAcpUsage?: (backend: 'agy' | 'claude') => Promise<AcpUsagePools | null>;
}

/** What `readAcpSubscriptionUsage` returns that the rows need (structural — no import of the ACP provider here). */
export interface AcpUsagePools {
  readonly pools: readonly { readonly pool: string; readonly window: 'five_hour' | 'week' | 'other'; readonly remainingPct: number; readonly resetAt?: string }[];
}

/** 공급자별 실패 격리(2026-10-11) — collector 가 «try 밖에서» 던지면 그 공급자만 한 error 행으로 바꾼다.
 *  ⛔ 종전 `Promise.all` 은 한 공급자의 예외(예: 키 조회 seam throw)가 usage «전체» 를 죽였다.
 *    `allSettled` 로 바꾸고 rejected 는 여기서 한 행으로 접는다 — 다른 공급자 행은 그대로 산다. */
type ZaiOutcome = { rows: AccountUsageRow[]; view: ZaiUsageView };

function isolateProviderRows(
  provider: AccountUsageRow['provider'],
  settled: PromiseSettledResult<AccountUsageRow[] | ZaiOutcome | null>,
): { rows: AccountUsageRow[]; zai: ZaiOutcome | null } {
  if (settled.status === 'fulfilled') {
    const value = settled.value;
    if (value === null) return { rows: [], zai: null };
    if (Array.isArray(value)) return { rows: value, zai: null };
    return { rows: value.rows, zai: value };
  }
  const detail = settled.reason instanceof Error ? settled.reason.message : String(settled.reason);
  debug.log('usage', 'provider-failed', { provider, detail });
  return {
    rows: [{
      provider,
      accountName: 'default',
      accountCount: 1,
      soleAccount: true,
      credits: { status: 'error', detail },
      subscription: { status: 'unavailable', reason: 'query-does-not-supply' },
      resetCredits: { status: 'unavailable', detail },
    }],
    zai: null,
  };
}

export async function collectUnifiedUsage(deps: UnifiedUsageDeps = {}): Promise<UnifiedUsageReport> {
  const [codexSettled, claudeSettled, grokSettled, openRouterSettled, zaiSettled, agySettled] = await Promise.allSettled([
    collectCodexRows(deps),
    collectClaudeRows(deps),
    collectGrokRows(deps),
    collectOpenRouterRows(deps),
    collectZaiRows(deps),
    collectAcpRows('agy', deps),
  ]);
  const agy = isolateProviderRows('agy', agySettled);
  const codex = isolateProviderRows('codex', codexSettled);
  const claude = isolateProviderRows('claude', claudeSettled);
  const grok = isolateProviderRows('grok', grokSettled);
  const openRouter = isolateProviderRows('openrouter', openRouterSettled);
  const zai = isolateProviderRows('zai', zaiSettled);
  const zaiRows = zai.zai?.rows ?? zai.rows;
  return {
    rows: [...codex.rows, ...claude.rows, ...grok.rows, ...openRouter.rows, ...zaiRows, ...agy.rows],
    accountCounts: {
      codex: codex.rows.length,
      grok: grok.rows.length,
      openrouter: openRouter.rows.length,
      // ⛔ claude 도 토큰이 없으면(행 0) 칸을 안 싣는다 — 종전 JSON·문면과 바이트 동일(0행 ≠ 0% 사용).
      ...(claude.rows.length > 0 ? { claude: claude.rows.length } : {}),
      // ⛔ 키가 없으면 칸 자체를 안 싣는다 — 종전 JSON·문면과 바이트 동일.
      // 종전과 같게: 조회가 성공했으면(창이 비어도) zai 1 · 실패해 error 행만 남았어도 1(실패 행도 센다).
      ...(zai.zai || zai.rows.length > 0 ? { zai: 1 } : {}),
      ...(agy.rows.length > 0 ? { agy: agy.rows.length } : {}),
    },
    ...(zai.zai ? { zaiCodingPlan: zai.zai.view } : {}),
  };
}

/** ACP-PARITY-METERING — vendor CLI `/usage` reads are slow (a CLI start); reuse a read as long as a Claude OAuth read (15 min), a failure 5. */
const acpUsageCache = new Map<'agy' | 'claude', { at: number; ok: boolean; value: AcpUsagePools | null }>();

/** 시험 전용 — ACP 사용량 캐시를 비운다. */
export function resetAcpUsageCacheForTest(): void {
  acpUsageCache.clear();
}

async function liveAcpUsage(backend: 'agy' | 'claude'): Promise<{ at: number; value: AcpUsagePools } | null> {
  const { ACP_LLM_BACKENDS, acpBackendInstalled } = await import('../llm/acp-llm/backends.js');
  const profile = ACP_LLM_BACKENDS[backend];
  // The status command is the vendor CLI itself (`agy` · `claude`), not the ACP adapter.
  if (!acpBackendInstalled({ ...profile, bin: { command: profile.usage.command, extra: profile.bin.extra } })) return null;
  const { readAcpSubscriptionUsage } = await import('../llm/acp-llm/provider.js');
  const { elanousStateRoot } = await import('../autopilot/state-paths.js');
  // A vendor read is stopped after 60 s; a claim older than two of them belongs to a process that is gone.
  return await sharedAcpUsage(backend, async () => ({ pools: (await readAcpSubscriptionUsage(backend)).pools }),
    { stateRoot: elanousStateRoot(), shareMs: 10 * 60_000, failMs: 2 * 60_000, claimMs: 2 * 60_000 }); // not-policy: how long one reading is shared (DIRECTOR 12-25)
}

/** One row per vendor pool: the five-hour window on the credits axis, the weekly window on the subscription axis.
 *  No CLI (or the test runtime without a seam) = no rows (0 rows ≠ 0% used). */
async function collectAcpRows(backend: 'agy' | 'claude', deps: UnifiedUsageDeps): Promise<AccountUsageRow[]> {
  const nowMs = (deps.now ?? Date.now)();
  const read = async (): Promise<{ at: number; value: AcpUsagePools | null }> => {
    if (deps.readAcpUsage) return { at: nowMs, value: await deps.readAcpUsage(backend) };
    return (process.env.NODE_ENV === 'test' ? null : await liveAcpUsage(backend)) ?? { at: nowMs, value: null };
  };
  let value: AcpUsagePools | null;
  const cached = deps.readAcpUsage ? undefined : acpUsageCache.get(backend);
  let observedAtMs = nowMs;
  const failed = (detail: string): AccountUsageRow[] => [{
    provider: backend, accountName: 'default', accountCount: 1, soleAccount: true,
    credits: { status: 'error', detail },
    quotaObservations: [{ account: 'default', pool: null, window: null, observedAtMs, status: 'error' }],
    subscription: { status: 'unavailable', reason: 'query-does-not-supply' }, resetCredits: { status: 'not-applicable' },
  }];
  if (cached && nowMs - cached.at < (cached.ok ? CLAUDE_USAGE_CACHE_MS : CLAUDE_USAGE_FAILURE_CACHE_MS)) {
    observedAtMs = cached.at;
    if (!cached.ok) return failed('ACP quota query failed');
    value = cached.value;
  } else {
    // The stamp is the reading's own: a shared answer may be some minutes old.
    try { ({ at: observedAtMs, value } = await read()); acpUsageCache.set(backend, { at: observedAtMs, ok: true, value }); }
    catch (err) {
      acpUsageCache.set(backend, { at: nowMs, ok: false, value: null });
      const detail = err instanceof Error ? err.message : String(err);
      debug.log('usage', 'acp-usage-failed', { backend, detail });
      return failed(detail);
    }
  }
  if (!value) return [];
  const names = [...new Set(value.pools.map((p) => p.pool))];
  return names.map((pool) => {
    const five = value!.pools.find((p) => p.pool === pool && p.window === 'five_hour');
    const week = value!.pools.find((p) => p.pool === pool && p.window === 'week');
    const resetMs = (w: typeof five): number | null => (w?.resetAt ? Date.parse(w.resetAt) : null);
    // A row means the week (the caps and the curve are weekly); the session is in quotaObservations. agy's row said the session's 0% next
    // to the week's reset (12-22: 12% of the week read as 0%), so its session leads only while it is the one that is used up.
    const lead = backend !== 'claude' && five && five.remainingPct <= 0 ? five : week ?? five;
    const leadReset = resetMs(lead);
    return {
      provider: backend,
      accountName: pool,
      quotaObservations: value!.pools.filter((w) => w.pool === pool).map((w) => {
        const key = { account: 'default', pool, window: w.window, observedAtMs };
        const resetsAtMs = resetMs(w);
        return Number.isFinite(w.remainingPct)
          ? { ...key, status: 'ok', remainingPercent: w.remainingPct,
              ...(resetsAtMs !== null && Number.isFinite(resetsAtMs) ? { resetsAtMs } : {}) }
          : { ...key, status: 'unknown' };
      }),
      accountCount: names.length,
      soleAccount: names.length === 1,
      credits: {
        status: 'ok', usedPercent: lead ? Math.max(0, 100 - lead.remainingPct) : null, periodType: !lead ? null : lead === five ? 'session' : 'weekly',
        periodStart: null, periodEnd: leadReset !== null && Number.isFinite(leadReset) ? new Date(leadReset).toISOString() : null,
        monthlyLimit: null, used: lead ? Math.max(0, 100 - lead.remainingPct) : null, onDemandCap: null, onDemandUsed: null,
        prepaidBalance: null, balance: null, hasCredits: null, unlimited: null,
      },
      subscription: week && resetMs(week) !== null && Number.isFinite(resetMs(week)!)
        ? { status: 'available', remainingPercent: week.remainingPct, resetsAt: resetMs(week)!, windowKind: 'weekly' }
        : { status: 'unavailable', reason: 'query-does-not-supply' },
      resetCredits: { status: 'not-applicable' },
    } satisfies AccountUsageRow;
  });
}

/** 실 OAuth usage 엔드포인트는 5~10분 간격에도 429 를 낸다(fetchers/claude.ts 머리말 · 기본 주기 15분).
 *  nexus `/api/usage` 는 30초 캐시로 이 조립을 부르므로, 기본 조회 경로(심 없음)는 성공 스냅숏을 15분 재사용한다. */
const CLAUDE_USAGE_CACHE_MS = 15 * 60_000;
/** 실패(429 등)도 5분 재사용한다 — 429 가 이어지는 동안 30초마다 다시 치지 않게. */
const CLAUDE_USAGE_FAILURE_CACHE_MS = 5 * 60_000;
type ClaudeUsageCacheEntry = { readonly at: number; readonly token: string } & (
  | { readonly ok: true; readonly snap: UsageSnapshot }
  | { readonly ok: false; readonly error: unknown });
let claudeUsageCache: ClaudeUsageCacheEntry | null = null;

/** 시험 전용 — 모듈 캐시를 비운다. */
export function resetClaudeUsageCacheForTest(): void {
  claudeUsageCache = null;
}

async function fetchClaudeCached(token: string, nowMs: number, fetchRaw: () => Promise<UsageSnapshot>): Promise<UsageSnapshot> {
  const c = claudeUsageCache;
  // 캐시 키 = 토큰 — 토큰이 바뀌면(재로그인·계정 교체) 옛 계정 값을 새 행으로 보이지 않는다.
  if (c && c.token === token && nowMs - c.at < (c.ok ? CLAUDE_USAGE_CACHE_MS : CLAUDE_USAGE_FAILURE_CACHE_MS)) {
    if (c.ok) return c.snap;
    throw c.error;
  }
  try {
    const snap = await fetchRaw();
    claudeUsageCache = { at: nowMs, token, ok: true, snap };
    return snap;
  } catch (error) {
    claudeUsageCache = { at: nowMs, token, ok: false, error };
    throw error;
  }
}

/** Claude Code 구독 행 — 5시간 창(credits 축) ⊕ 7일 창(subscription 축).
 *  ⛔ 토큰이 없으면 행을 «안» 만든다(0행 ≠ 0% 사용) — openrouter·zai 키와 같은 접기. */
async function collectClaudeRows(deps: UnifiedUsageDeps): Promise<AccountUsageRow[]> {
  // ⛔ 시험 런타임은 심이 없으면 «토큰 없음»으로 본다 — 실제 자격 파일을 읽으면
  //   심을 모르는 옛 시험이 실제 네트워크를 치게 된다(openrouter·zai 키와 같은 이유).
  const resolveToken = deps.resolveClaudeToken
    ?? (process.env.NODE_ENV === 'test' ? () => null : resolveClaudeAccessToken);
  let token: string | null;
  try {
    token = resolveToken();
  } catch (err) {
    // 자격 파일이 깨진 경우를 «토큰 없음»과 가를 수 있게 관측만 남긴다(행은 안 만든다).
    debug.log('usage', 'claude-token-resolve-failed', { detail: err instanceof Error ? err.message : String(err) });
    token = null;
  }
  // No readable OAuth token (a login the CLI keeps elsewhere): the CLI's own `/usage` — the same subscription the ACP brain uses.
  if (!token) return await collectAcpRows('claude', deps);
  const base = {
    provider: 'claude' as const,
    accountName: 'default',
    accountCount: 1,
    soleAccount: true,
    resetCredits: { status: 'not-applicable' } as const,
  };
  const tokenKey = token;
  const fetchClaude = deps.fetchClaude ?? (() => fetchClaudeCached(
    tokenKey, (deps.now ?? Date.now)(), deps.fetchClaudeUncached ?? (() => createClaudeFetcher().fetch())));
  try {
    const snap = await fetchClaude();
    const fiveHour = snap.windows.find((w) => w.model === undefined && w.kind === 'session');
    const weekly = snap.windows.find((w) => w.model === undefined && w.kind === 'weekly');
    return [{
      ...base,
      credits: claudeCreditsFromWindow(fiveHour),
      subscription: claudeSubscriptionFromWindow(weekly),
      quotaObservations: snap.windows.filter((w) => Number.isFinite(w.used)).map((w) => ({
        account: base.accountName, pool: w.model ?? null, window: w.kind, status: 'ok',
        remainingPercent: Math.max(0, Math.min(100, 100 - w.used)),
        ...(isValidEpochMs(w.resetsAt) ? { resetsAtMs: w.resetsAt } : {}),
      })),
    }];
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    debug.log('usage', 'claude-fetch-failed', { detail });
    return [{
      ...base,
      credits: { status: 'error', detail },
      quotaObservations: [{ account: base.accountName, pool: null, window: null, status: 'error' }],
      subscription: { status: 'unavailable', reason: 'query-does-not-supply' },
    }];
  }
}

function claudeCreditsFromWindow(window: RateWindow | undefined): CreditAxis {
  const periodEnd = window && isValidEpochMs(window.resetsAt) ? new Date(window.resetsAt) : null;
  const periodStartEpoch = periodEnd !== null && window !== undefined && isPositiveFinite(window.windowMinutes)
    ? periodEnd.getTime() - window.windowMinutes * 60_000
    : null;
  const periodStart = periodStartEpoch !== null && isValidDateMs(periodStartEpoch) ? new Date(periodStartEpoch) : null;
  return {
    status: 'ok',
    usedPercent: window ? window.used : null,
    periodType: window?.kind ?? null,
    periodStart: periodStart?.toISOString() ?? null,
    periodEnd: periodEnd?.toISOString() ?? null,
    monthlyLimit: null,
    used: window ? window.used : null,
    onDemandCap: null,
    onDemandUsed: null,
    prepaidBalance: null,
    balance: null,
    hasCredits: null,
    unlimited: null,
  };
}

function claudeSubscriptionFromWindow(window: RateWindow | undefined): SubscriptionAxis {
  if (!window) return { status: 'unavailable', reason: 'query-does-not-supply' };
  return {
    status: 'available',
    remainingPercent: window.remainingPercent,
    resetsAt: window.resetsAt,
    windowKind: window.kind,
  };
}

/** ZAI-CODING-PLAN-PROVIDER — GLM Coding Plan 의 5h·주 창 ⊕ 잔액(extra usage) 사용.
 *  ⓒ 공식 조회(`/api/monitor/usage/quota/limit`)가 되면 그 값 · 안 되면 ⓐ 우리 적산 ⊕ ⓑ 429 리셋 시각으로 «추정».
 *  ⛔ 키가 없으면 행을 «안» 만든다. ⛔ 시험 런타임은 seam 이 없으면 «키 없음»(키 캐시는 파일이라 스크럽을 통과한다). */
async function collectZaiRows(deps: UnifiedUsageDeps): Promise<{ rows: AccountUsageRow[]; view: ZaiUsageView } | null> {
  // ⛔ 시험 런타임(NODE_ENV=test)은 seam 이 없으면 «env 의 ZAI_API_KEY 만» 본다 — 키 캐시 «파일»은 env 스크럽을 통과해
  //   seam 을 모르는 옛 usage 시험이 실제 Z.ai 를 치게 되기 때문이다. env 로 키를 주면 test 에서도 행이 선다.
  const key = (deps.zaiKey ?? (process.env.NODE_ENV === 'test' ? () => process.env.ZAI_API_KEY?.trim() || undefined : () => (zaiStandsBy() ? getZaiApiKey() : undefined)))();
  if (!key) return null;
  const nowMs = (deps.now ?? Date.now)();
  // ⛔ 조회가 «던져도» usage 전체를 죽이지 않는다 — 실패는 결과값으로 바꿔 추정 표로 간다.
  const quota: ZaiQuotaResult = await (deps.fetchZaiQuota ?? (() => fetchZaiQuota()))()
    .catch((error: unknown) => ({ status: 'error' as const, detail: error instanceof Error ? error.message : String(error) }));
  const view = buildZaiUsageView(quota, (deps.readZaiLedger ?? (() => readZaiLedger()))(), nowMs);
  const base = { provider: 'zai' as const, accountCount: 1, soleAccount: true, resetCredits: { status: 'not-applicable' } as const };
  const sourceLabel = { official: '공식', next_flush_time: 'next_flush_time', estimated: '추정' } as const;
  const rows: AccountUsageRow[] = view.windows.map((w) => {
    const windowMs = w.window === '5h' ? 5 * 3_600_000 : 7 * 86_400_000;
    const usedPercent = w.limit > 0 ? Math.round((w.used / w.limit) * 1000) / 10 : null;
    const end = w.resetAt !== null && isValidEpochMs(w.resetAt) ? new Date(w.resetAt) : null;
    const kind: WindowKind = w.window === '5h' ? 'session' : 'weekly';
    return {
      ...base,
      accountName: w.window === '5h' ? 'plan-5h' : 'plan-week',
      credits: {
        status: 'ok',
        usedPercent,
        periodType: kind,
        periodStart: end ? new Date(end.getTime() - windowMs).toISOString() : null,
        periodEnd: end?.toISOString() ?? null,
        monthlyLimit: null,
        used: w.used,
        onDemandCap: null,
        onDemandUsed: null,
        prepaidBalance: null,
        balance: null,
        hasCredits: null,
        unlimited: false,
      },
      // 리셋 시각을 모르면 «available» 로 NaN 을 흘리지 않는다.
      subscription: usedPercent === null || !end
        ? { status: 'unavailable', reason: 'query-does-not-supply' }
        : { status: 'available', remainingPercent: Math.round((100 - usedPercent) * 10) / 10, resetsAt: end.getTime(), windowKind: kind },
      // ⓐ 우리 적산을 공식 값 옆에 같이 둔다 — 공식은 정수 크레딧으로 내려 작은 호출이 0 으로 보인다(10-11 실측).
      note: `${w.used}/${w.limit} 크레딧 · 출처=${sourceLabel[w.source]}${w.resetAt === null ? ' · 리셋 시각 모름' : ''}`
        + (w.source === 'official' ? ` · elanous 적산 ${w.window === '5h' ? view.local.fiveHour.used : view.local.weekly.used}` : ''),
    };
  });
  rows.push({
    ...base,
    accountName: 'extra-usage',
    credits: {
      status: 'ok', usedPercent: null, periodType: 'extra-usage', periodStart: null, periodEnd: null,
      monthlyLimit: null, used: view.balanceCredits, onDemandCap: null, onDemandUsed: null,
      prepaidBalance: null, balance: null, hasCredits: null, unlimited: false,
    },
    subscription: { status: 'unavailable', reason: 'not-a-subscription' },
    note: `잔액 사용 ${view.balanceCredits} 크레딧(추정 · 최근 7일)${view.lastLimit ? ` · 마지막 한도 코드 ${view.lastLimit.code}` : ''}`,
  });
  return { rows, view };
}

async function collectCodexRows(deps: UnifiedUsageDeps): Promise<AccountUsageRow[]> {
  const listed = (deps.listCodexAccounts ?? listCodexAccountsInStore)();
  const accounts = listed;
  const accountCount = accounts.length;
  const soleAccount = accountCount === 1;
  // ⛔⭐ CODEX-USAGE-MIRROR-HOME (12-10 · 손 호스트 «default ✗ · team ✗ · third 100%» 오표시): the accounts were listed from the
  //   READ store (`codexAccountReadStorePath` — on an access-only hand host that is the HQ owner mirror), but their homes
  //   were looked up in the local `~/.elanous/auth.json`. There `team` was a stale October row (401 → ✗) and `third` had
  //   no row at all, so its fetch ran against ~/.codex and printed the DEFAULT account's 100% under the name «third»
  //   (HQ said third 26%). The home comes from the same store the account came from — one store, like the run path.
  const readStorePath = deps.loadCodexHome ? undefined : codexAccountReadStorePath(authStorePath());
  const loadHome = deps.loadCodexHome ?? ((storeKey: string) => loadTokens(storeKey, readStorePath)?.codexHome);
  const fetchOne = deps.fetchCodex ?? ((opts: CodexFetcherOpts) => createCodexFetcher(opts).fetch());
  const listResetCredits = deps.listCodexResetCredits ?? listCodexResetCredits;
  const warningWindowMs = deps.resetCreditExpiryWarningMs ?? configuredResetCreditExpiryWarningMs();
  const nowMs = (deps.now ?? Date.now)();

  // live reads validate; an injected fetcher (tests) validates only when it asks (validateCodexHome: true)
  const shouldValidateHome = deps.validateCodexHome ?? !deps.fetchCodex;

  const rows: AccountUsageRow[] = [];
  // an injected fetcher (tests) never reads the host — fake homes are not «stale»
  const homeExists = deps.codexHomeExists ?? (deps.fetchCodex ? () => true : existsSync);
  for (const account of accounts) {
    const storedHome = loadHome(account.storeKey);
    // OPS-AUTH-TEST-ISOLATION: when validation is on (live reads, or a test that asks), a /tmp or missing codexHome is RED first.
    {
      const homeToCheck = storedHome ?? (account.name === 'default' && shouldValidateHome ? defaultCodexHome() : undefined);
      if (shouldValidateHome && homeToCheck) {
        const health = inspectCodexHomePath(homeToCheck, {
          ...(deps.codexHomeExists ? { exists: deps.codexHomeExists } : {}),
        });
        if (health.status === 'red') {
          rows.push({
            provider: 'codex',
            accountName: account.name,
            accountCount,
            soleAccount,
            credits: { status: 'error', detail: `invalid-codex-home:${health.reason} (${health.home})` },
            subscription: { status: 'unavailable', reason: 'query-does-not-supply' },
            resetCredits: { status: 'unavailable', detail: `invalid-codex-home:${health.reason}` },
            codexHomeHealth: { status: 'red', reason: health.reason, home: health.home },
            note: health.reason === 'temp-path'
              ? `⛔ RED: codexHome 이 임시 경로(${health.home})를 가리킴 — 테스트 오염 의심 · elanous login openai-codex 로 복구`
              : `⛔ RED: codexHome 경로 없음(${health.home}) — elanous login openai-codex 로 복구`,
          });
          continue;
        }
      }
    }
    // ⛔⭐ CODEX-DEFAULT-TEST-LEAK (12-06): a stored home that no longer exists made `codex app-server` exit 1 —
    //   the row said only «exited (code=1)» and rotation skipped the account. The default account's home has a rule
    //   (CODEX_HOME || ~/.codex), so a vanished stored home falls back to it; a named account says what is wrong.
    const staleHome = storedHome !== undefined && !homeExists(storedHome);
    if (staleHome) {
      debug.log('budget.usage', 'codex-stale-home', { account: account.name, home: storedHome, fallback: account.name === 'default' ? 'default-rule' : 'none' }, { level: 'warn' });
    }
    if (staleHome && account.name !== 'default') {
      rows.push({
        provider: 'codex',
        accountName: account.name,
        accountCount,
        soleAccount,
        credits: { status: 'error', detail: `codexHome missing: ${storedHome} — re-import: elanous provider codex account import ${account.name} --home <home>` },
        subscription: { status: 'unavailable', reason: 'query-does-not-supply' },
        resetCredits: { status: 'unavailable', detail: 'codexHome missing' },
      });
      continue;
    }
    // A named account without a home would be read through the default home and show the DEFAULT account's numbers
    //   under its own name — say «unknown home» instead (✗ with a reason, never another account's percent).
    if (storedHome === undefined && account.name !== 'default') {
      debug.log('budget.usage', 'codex-home-unknown', { account: account.name }, { level: 'warn' });
      rows.push({
        provider: 'codex',
        accountName: account.name,
        accountCount,
        soleAccount,
        credits: { status: 'error', detail: `codexHome unknown for ${account.name} — the store that lists it records no home (re-import: elanous provider codex account import ${account.name} --home <home>)` },
        subscription: { status: 'unavailable', reason: 'query-does-not-supply' },
        resetCredits: { status: 'unavailable', detail: 'codexHome unknown' },
      });
      continue;
    }
    const home = staleHome ? undefined : storedHome;
    // the default account's home is ~/.codex (or CODEX_HOME) on a live read only — an injected fetcher (tests) never reads the host's
    const readHome = home ?? (account.name === 'default' && !deps.fetchCodex ? (process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')) : undefined);
    const token = codexTokenAxis(readHome, deps.readCodexAuth);
    const loginFile = readHome === undefined ? undefined : codexAccountLoginFile(account.name, readHome);
    const resetCreditsPromise = collectResetCreditExpiry(listResetCredits, readHome, loginFile, warningWindowMs, nowMs)
      .catch((error): ResetCreditExpiryAxis => ({
        status: 'unavailable',
        detail: error instanceof Error ? error.message : String(error),
      }));
    try {
      const snap = await fetchOne(home ? { codexHome: home } : {});
      const signals = deps.fetchCodex ? deps.codexHomeSignals?.(home) : codexHomeSignals(home ?? (account.name === 'default' ? (process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')) : undefined), nowMs);
      rows.push({
        provider: 'codex',
        accountName: account.name,
        accountCount,
        soleAccount,
        // Keep the weekly account window even when the leading window is a session.
        quotaObservations: snap.windows.filter(w => w.kind === 'weekly' && w.model === undefined).map(w => ({
          account: account.name, pool: null, window: w.kind, status: 'ok' as const, remainingPercent: w.remainingPercent,
          ...(isValidEpochMs(w.resetsAt) ? { resetsAtMs: w.resetsAt } : {}),
        })),
        credits: creditsFromCodexSnapshot(snap),
        subscription: subscriptionFromCodexSnapshot(snap),
        resetCredits: await resetCreditsPromise,
        ...(token ? { token } : {}),
        ...(signals?.length ? { signals } : {}),
      });
    } catch (err) {
      rows.push({
        provider: 'codex',
        accountName: account.name,
        accountCount,
        soleAccount,
        credits: { status: 'error', detail: err instanceof Error ? err.message : String(err) },
        subscription: { status: 'unavailable', reason: 'query-does-not-supply' },
        resetCredits: await resetCreditsPromise,
        ...(token ? { token } : {}),
      });
    }
  }
  return rows;
}

/** GUARDIAN-STATE-STALE-CREDITS (대표 12-02 P0): the quota signals of every local CODEX_HOME (`~/.codex*`) logged in to the SAME
 *  account as `home` (account tag = a hash of the account id · never the id), with their age. 12-02: the team account's owner
 *  home kept an 11-30 «100 %» past the 12-02 reset and a seat picker read it raw — this column makes such a signal visible.
 *  Never throws (unknown = no column). */
export function codexHomeSignals(home: string | undefined, nowMs: number): CodexHomeSignal[] {
  if (!home) return [];
  try {
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const { quotaSignalDir, QUOTA_SIGNAL_MAX_AGE_MS } = require('./codex-reset-credit-state.js') as typeof import('./codex-reset-credit-state.js');
    const { codexAccountTag } = require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js');
    const want = codexAccountTag(home);
    if (!want) return [];
    const dir = quotaSignalDir(); const hd = homedir();
    const out: CodexHomeSignal[] = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith('codex-quota-signal-') || !f.endsWith('.json')) continue;
      let j: { measuredHome?: unknown; usedPercent?: unknown; observedAt?: unknown; resetsAtMs?: unknown };
      try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as typeof j; } catch { continue; }
      const mh = typeof j.measuredHome === 'string' ? j.measuredHome : '';
      if (!mh || path.dirname(mh) !== hd || !path.basename(mh).startsWith('.codex')) continue; // local CLI homes only (no test / mirror dirs)
      if (codexAccountTag(mh) !== want) continue;
      const obs = typeof j.observedAt === 'string' ? Date.parse(j.observedAt) : Number.NaN;
      const age = Number.isFinite(obs) ? nowMs - obs : Number.NaN;
      const passed = typeof j.resetsAtMs === 'number' && Number.isFinite(j.resetsAtMs) && j.resetsAtMs <= nowMs;
      out.push({ home: mh.replace(hd, '~'), usedPercent: typeof j.usedPercent === 'number' && Number.isFinite(j.usedPercent) ? j.usedPercent : null,
        ageMin: Number.isFinite(age) ? Math.max(0, Math.round(age / 60_000)) : null,
        state: passed ? 'reset-passed' : !(age <= QUOTA_SIGNAL_MAX_AGE_MS) ? 'stale' : 'fresh' });
    }
    return out.sort((a, b) => a.home.localeCompare(b.home));
  } catch { return []; }
}

/** `· 신호 ~/.codex-new 0% 1분 · ~/.codex-team-owner 100% 31h 낡음(리셋 지남 = 모름)` */
export function formatCodexHomeSignals(signals: readonly CodexHomeSignal[] | undefined): string {
  if (!signals?.length) return '';
  const age = (m: number | null) => (m === null ? '?' : m < 120 ? `${m}분` : `${Math.round(m / 60)}h`);
  return `  · 신호 ${signals.map(s => `${s.home} ${s.usedPercent ?? '?'}% ${age(s.ageMin)}${s.state === 'fresh' ? '' : s.state === 'stale' ? ' 낡음(=모름)' : ' 리셋 지남(=모름)'}`).join(' · ')}`;
}

/** The login's own expiry from `<home>/auth.json`: access JWT `exp` ⊕ `last_refresh` — times only, the token never leaves. */
export function codexTokenAxis(home: string | undefined, read: (home: string) => string = (h) => readFileSync(join(h, 'auth.json'), 'utf8')): AccountUsageRow['token'] | undefined {
  if (!home) return undefined;
  try {
    const j = JSON.parse(read(home)) as { last_refresh?: unknown; tokens?: { access_token?: unknown } };
    const tok = typeof j.tokens?.access_token === 'string' ? j.tokens.access_token : null;
    const exp = tok ? decodeJWTPayload(tok)?.exp : undefined;
    return { home: home.replace(homedir(), '~'), accessExpiresAt: typeof exp === 'number' ? new Date(exp * 1000).toISOString() : null, lastRefresh: typeof j.last_refresh === 'string' ? j.last_refresh : null };
  } catch { return undefined; }
}

async function collectGrokRows(deps: UnifiedUsageDeps): Promise<AccountUsageRow[]> {
  const resolve = deps.resolveGrokCredential ?? resolveGrokCredential;
  let present = true;
  try {
    present = resolve() !== null;
  } catch {
    present = true;
  }
  if (!present) return [];
  const result = await (deps.fetchGrok
    ? deps.fetchGrok()
    : fetchGrokUsage({
        ...(deps.fetchGrokImpl ? { fetchImpl: deps.fetchGrokImpl } : {}),
        ...(deps.grokSignal ? { signal: deps.grokSignal } : {}),
      }));
  const accountCount = 1;
  const base = {
    provider: 'grok' as const,
    accountName: GROK_ACCOUNT_NAME,
    accountCount,
    soleAccount: true,
    subscription: GROK_SUBSCRIPTION_AXIS,
    resetCredits: { status: 'not-applicable' } as const,
  };
  if (result.status === 'ok') {
    return [{
      ...base,
      subscription: grokUsageToSubscriptionAxis(result.usage),
      credits: grokUsageToCreditAxis(result.usage),
    }];
  }
  if (result.status === 'no-subscription') {
    return [{ ...base, credits: { status: 'no-subscription' } }];
  }
  if (result.status === 'unauthorized') {
    return [{ ...base, credits: { status: 'unauthorized' } }];
  }
  return [{ ...base, credits: { status: 'error', detail: result.detail } }];
}

/**
 * 「만료 임박」으로 볼 창 — 기본 24시간.
 *
 * ⛔ 종전엔 env 가 «없으면» undefined 를 돌려줬고, 그러면 판정이
 *   `unavailable (invalid-warning-window)` 로 «막혔다». 그래서 사람이 그 env 이름을
 *   «알아야만» 「리셋권이 있나」를 볼 수 있었다(2026-08-19 실측: 세 계정 전부 그 상태).
 * 🔑 그런데 창은 「임박이냐」를 가를 뿐이고, ***「있나/없나」는 창과 무관하다***.
 *   ⇒ 기본을 주면 `none`·`available`·`expired` 가 «그냥 보인다». env 는 여전히 이긴다.
 * ⛔ 잘못된 값(음수·NaN)은 «조용히 기본으로 접지 않고» undefined 를 돌려준다 —
 *   사람이 오타를 냈다는 사실이 산출에서 사라지면 안 된다.
 */
export const DEFAULT_RESET_CREDIT_EXPIRY_WARNING_MS = 24 * 60 * 60 * 1000;

function configuredResetCreditExpiryWarningMs(): number | undefined {
  const raw = process.env.ELANOUS_CODEX_RESET_CREDIT_EXPIRY_WARNING_MS?.trim();
  if (!raw) return DEFAULT_RESET_CREDIT_EXPIRY_WARNING_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

async function collectResetCreditExpiry(
  listResetCredits: (opts: { env?: NodeJS.ProcessEnv; authFilePath?: string }) => Promise<CodexResetCreditsResult>,
  home: string | undefined,
  /** This account's own login file · null = the file there holds another account's login (its tickets are not this account's). */
  loginFile: string | null | undefined,
  warningWindowMs: number | undefined,
  nowMs: number,
): Promise<ResetCreditExpiryAxis> {
  if (loginFile === null) return { status: 'unavailable', detail: 'another account is logged in there' };
  const listed = await listResetCredits(home ? { env: envLiteral({ CODEX_HOME: home }), ...(loginFile ? { authFilePath: loginFile } : {}) } : {});
  if (!listed.ok) return { status: 'unavailable', detail: listed.kind };
  return describeResetCreditExpiry(listed.value.credits, warningWindowMs, nowMs);
}

function creditsFromCodexSnapshot(snap: UsageSnapshot): CreditAxis {
  const brand = snap.windows.find((w) => w.model === undefined) ?? snap.windows[0];
  const periodEnd = brand && isValidEpochMs(brand.resetsAt) ? new Date(brand.resetsAt) : null;
  const periodStartEpoch = periodEnd && isPositiveFinite(brand.windowMinutes)
    ? periodEnd.getTime() - brand.windowMinutes * 60_000
    : null;
  const periodStart = periodStartEpoch !== null && isValidDateMs(periodStartEpoch)
    ? new Date(periodStartEpoch)
    : null;
  return {
    status: 'ok',
    usedPercent: brand ? brand.used : null,
    periodType: brand?.kind ?? null,
    periodStart: periodStart?.toISOString() ?? null,
    periodEnd: periodEnd?.toISOString() ?? null,
    monthlyLimit: null,
    used: brand ? brand.used : null,
    onDemandCap: null,
    onDemandUsed: null,
    prepaidBalance: snap.credits?.balance ?? null,
    balance: snap.credits?.balance ?? null,
    hasCredits: snap.credits?.hasCredits ?? null,
    unlimited: snap.credits?.unlimited ?? null,
  };
}

function subscriptionFromCodexSnapshot(snap: UsageSnapshot): SubscriptionAxis {
  const brand = snap.windows.find((w) => w.model === undefined) ?? snap.windows[0];
  if (!brand) return { status: 'unavailable', reason: 'query-does-not-supply' };
  return {
    status: 'available',
    remainingPercent: brand.remainingPercent,
    resetsAt: brand.resetsAt,
    windowKind: brand.kind as WindowKind,
  };
}

/** 결정 2026-09-23 — OpenRouter 는 «선불 달러» 크레딧이다(창·리셋 없음).
 *  ⛔ 키가 없으면 행을 «안» 만든다(accounts=0 → 「없음」) — 키 없음은 «0달러»가 아니다.
 *  📏 응답 모양(실측 2026-09-23): `{data:{total_credits, total_usage}}` (USD). */
export const OPENROUTER_CREDITS_ENDPOINT = 'https://openrouter.ai/api/v1/credits';
export const OPENROUTER_KEY_ENDPOINT = 'https://openrouter.ai/api/v1/key';

/** 📏 CREDIT-READOUT 관측 — /key readout 이 «키 한도 note» 를 못 만든 이유를 남긴다.
 *  note 없는 openrouter 행만 보면 «/key 를 안 불렀나 · 404 인가 · 한도가 null(무제한) 인가» 가
 *  안 갈리므로 판단 근거를 로그에 남긴다(행·문면·원장 형식은 불변 — 진단 전용). */
const OPENROUTER_KEY_UNAVAILABLE_EVENT = 'openrouter-key-unavailable';
type OpenRouterKeyUnavailableReason = 'http-error' | 'limit-not-finite' | 'throw';
function logOpenRouterKeyUnavailable(reason: OpenRouterKeyUnavailableReason, detail?: string): void {
  debug.log('usage', OPENROUTER_KEY_UNAVAILABLE_EVENT, detail === undefined ? { reason } : { reason, detail });
}

export async function collectOpenRouterRows(deps: UnifiedUsageDeps = {}): Promise<AccountUsageRow[]> {
  // ⛔ 시험 런타임은 seam 이 없으면 «키 없음»으로 본다 — 키 캐시는 «파일»이라 env 스크럽을 통과해
  //   기존 시험들이 실제 네트워크를 치게 된다(seam 을 모르는 옛 시험이 다수).
  const key = (deps.openRouterKey ?? (process.env.NODE_ENV === 'test' ? () => undefined : getOpenRouterApiKey))();
  if (!key) return [];
  const base = {
    provider: 'openrouter' as const,
    accountName: 'default',
    accountCount: 1,
    soleAccount: true,
    subscription: { status: 'unavailable', reason: 'not-a-subscription' } as const,
    resetCredits: { status: 'not-applicable' } as const,
  };
  try {
    const res = await (deps.fetchOpenRouterImpl ?? fetch)(OPENROUTER_CREDITS_ENDPOINT, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401) return [{ ...base, credits: { status: 'unauthorized' } }];
    if (res.status === 403) {
      const keyRes = await (deps.fetchOpenRouterImpl ?? fetch)(OPENROUTER_KEY_ENDPOINT, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (keyRes.status === 401 || keyRes.status === 403) return [{ ...base, credits: { status: 'unauthorized' } }];
      if (!keyRes.ok) return [{ ...base, credits: { status: 'error', detail: `http-${keyRes.status}` } }];
      const body = (await keyRes.json()) as { data?: { usage?: unknown; usage_daily?: unknown; limit?: unknown; limit_remaining?: unknown } } | null;
      const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) / 1000 : null;
      const used = number(body?.data?.usage);
      const daily = number(body?.data?.usage_daily);
      const limit = number(body?.data?.limit);
      const remaining = number(body?.data?.limit_remaining);
      if (used === null && daily === null && limit === null && remaining === null) {
        return [{ ...base, credits: { status: 'error', detail: 'upstream-shape' } }];
      }
      const note = [
        daily !== null ? `이 키 오늘 사용 $${daily}` : '이 키 오늘 사용 모름',
        used !== null ? `이 키 총 사용 $${used}` : '이 키 총 사용 모름',
        ...(limit !== null ? [`키 한도 $${limit}${remaining !== null ? ` · 키 한도 남은 금액 $${remaining}` : ''}`] : []),
        '계정 잔액은 이 키로 조회 불가',
      ].join(' · ');
      return [{ ...base, note, credits: {
        status: 'ok', usedPercent: null, periodType: 'prepaid-usd', periodStart: null, periodEnd: null,
        monthlyLimit: null, used: null, ...(daily !== null ? { spentTodayUsd: daily } : {}),
        onDemandCap: null, onDemandUsed: null, prepaidBalance: null, balance: null, hasCredits: null, unlimited: null,
      } }];
    }
    if (!res.ok) return [{ ...base, credits: { status: 'error', detail: `http-${res.status}` } }];
    const body = (await res.json()) as { data?: { total_credits?: unknown; total_usage?: unknown } };
    const total = typeof body.data?.total_credits === 'number' ? body.data.total_credits : null;
    const used = typeof body.data?.total_usage === 'number' ? body.data.total_usage : null;
    if (total === null || used === null) return [{ ...base, credits: { status: 'error', detail: 'upstream-shape' } }];
    const balance = Math.round((total - used) * 100) / 100;
    let note: string | undefined;
    let spentTodayUsd: number | undefined;
    try {
      const keyRes = await (deps.fetchOpenRouterImpl ?? fetch)(OPENROUTER_KEY_ENDPOINT, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (keyRes.ok) {
        const keyBody = (await keyRes.json()) as { data?: { limit?: unknown; limit_remaining?: unknown; usage_daily?: unknown } };
        const usageDaily = keyBody.data?.usage_daily;
        if (typeof usageDaily === 'number' && Number.isFinite(usageDaily) && usageDaily >= 0) {
          spentTodayUsd = Math.round(usageDaily * 1000) / 1000;
        }
        const limit = keyBody.data?.limit;
        const limitRemaining = keyBody.data?.limit_remaining;
        if (typeof limit === 'number' && Number.isFinite(limit)
          && typeof limitRemaining === 'number' && Number.isFinite(limitRemaining)) {
          note = `키 한도 남은 금액 $${limitRemaining.toFixed(2)}`;
        } else {
          logOpenRouterKeyUnavailable('limit-not-finite',
            `limit=${JSON.stringify(limit) ?? 'absent'} limit_remaining=${JSON.stringify(limitRemaining) ?? 'absent'}`);
        }
      } else {
        logOpenRouterKeyUnavailable('http-error', `http-${keyRes.status}`);
      }
    } catch (err) {
      // Key metadata is optional; preserve the successful credits row when unavailable.
      logOpenRouterKeyUnavailable('throw', err instanceof Error ? err.message : String(err));
    }
    return [{
      ...base,
      ...(note ? { note } : {}),
      credits: {
        status: 'ok',
        usedPercent: total > 0 ? Math.round((used / total) * 1000) / 10 : null,
        periodType: 'prepaid-usd',
        periodStart: null,
        periodEnd: null,
        monthlyLimit: null,
        used: Math.round(used * 100) / 100,
        ...(spentTodayUsd !== undefined ? { spentTodayUsd } : {}),
        onDemandCap: null,
        onDemandUsed: null,
        prepaidBalance: total,
        balance,
        hasCredits: balance > 0,
        unlimited: false,
      },
    }];
  } catch (err) {
    return [{ ...base, credits: { status: 'error', detail: err instanceof Error ? err.message : String(err) } }];
  }
}

export function formatUsageCompact(report: UnifiedUsageReport, options: { width: number; nowMs: number }): string[] {
  return report.rows.map((row) => {
    const credits = row.credits;
    const subscription = row.subscription;
    const remaining = subscription.status === 'available' && Number.isFinite(subscription.remainingPercent)
      ? subscription.remainingPercent
      : credits.status === 'ok' && credits.usedPercent !== null && Number.isFinite(credits.usedPercent)
        ? Math.round((100 - credits.usedPercent) * 10) / 10
        : null;
    const period = subscription.status === 'available'
      ? subscription.windowKind
      : credits.status === 'ok' ? credits.periodType : null;
    const reset = subscription.status === 'available' ? subscription.resetsAt
      : credits.status === 'ok' && credits.periodEnd ? Date.parse(credits.periodEnd) : Number.NaN;
    const periodLabel = period ? `${formatCompactPeriod(period)} ` : '';
    const when = period === 'prepaid-usd' || period === 'extra-usage' ? '' : !isValidEpochMs(reset)
      ? ` · ${periodLabel}시각 모름`
      : reset <= options.nowMs
        ? ` · ${periodLabel}재조회 필요`
        : ` · ${periodLabel}${formatCompactReset(reset, options.nowMs)}에 다시 참`;
    const balance = credits.status === 'ok' && credits.balance !== null && Number.isFinite(credits.balance)
      ? ` · 크레딧 ${new Intl.NumberFormat('en-US', { maximumFractionDigits: credits.balance >= 1_000 ? 0 : 1 }).format(credits.balance)}` : '';
    const prefix = `${row.provider} `;
    const name = safeUsageAccountName(row.accountName);
    const remainingLabel = `남은 ${remaining === null ? '잔량 모름' : `${remaining}%`}`;
    const width = Number.isFinite(options.width) ? Math.max(0, Math.floor(options.width)) : 120;
    const suffix = ` · ${remainingLabel}${when}${balance}`;
    const available = width - visibleWidth(prefix) - visibleWidth(suffix);
    if (available >= 1) {
      const account = visibleWidth(name) <= available ? name
        : available === 1 ? '…' : `${compactSlice(name, available - 1)}…`;
      return `${prefix}${account}${suffix}`;
    }
    // The fixed labels can exceed very narrow widths even with no account name.
    // Keep the measured value when possible rather than slicing its digits.
    const essential = `${row.provider} · ${remainingLabel}`;
    if (visibleWidth(essential) <= width) return essential;
    if (visibleWidth(remainingLabel) <= width) return remainingLabel;
    const value = remaining === null ? '잔량 모름' : `${remaining}%`;
    if (visibleWidth(value) <= width) return value;
    return width > 0 ? '…' : '';
  });
}

function formatCompactPeriod(value: string): string {
  const period = value.replace(/^USAGE_PERIOD_TYPE_/, '').toLowerCase();
  switch (period) {
    case 'weekly': return '주간';
    case 'monthly': return '월간';
    case 'daily': return '일간';
    default: return period;
  }
}

function formatCompactReset(reset: number, nowMs: number): string {
  const remaining = reset - nowMs;
  if (remaining < 86_400_000) {
    if (remaining < 3_600_000) return `${Math.ceil(remaining / 60_000)}분 뒤`;
    return `${Math.ceil(remaining / 3_600_000)}시간 뒤`;
  }
  const date = new Date(reset);
  const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
  return `${date.getMonth() + 1}/${date.getDate()} (${weekdays[date.getDay()]}) ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function compactSlice(text: string, width: number): string {
  let result = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    if (visibleWidth(result + segment) > width) break;
    result += segment;
  }
  return result;
}

export function formatUnifiedUsage(report: UnifiedUsageReport): string {
  const lines: string[] = [
    'usage — 계정마다 한 행 · 크레딧 축과 구독 축은 각각 칸',
  ];
  for (const provider of ['codex', 'grok', 'openrouter'] as const) {
    const count = report.accountCounts[provider];
    lines.push(`  ${provider}  accounts=${count}${count === 1 ? '  (하나뿐)' : count === 0 ? '  (없음)' : ''}`);
  }
  // ⛔ claude 토큰이 없으면 줄을 안 낸다 — 종전 문면과 바이트 동일.
  if (report.accountCounts.claude !== undefined) {
    const count = report.accountCounts.claude;
    lines.push(`  claude  accounts=${count}${count === 1 ? '  (하나뿐)' : ''}  (Claude Code 구독 · 5시간 창 ⊕ 7일 창)`);
  }
  // ⛔ 키가 없으면 줄을 안 낸다 — 종전 문면과 바이트 동일.
  if (report.accountCounts.zai !== undefined) lines.push(`  zai  accounts=${report.accountCounts.zai}  (GLM Coding Plan)`);
  lines.push('  provider    account     accounts  credits.usedPercent  credits.window              window-resets-in       reset-credit-expiry                  subscription');
  for (const row of report.rows) {
    lines.push(formatRow(row));
  }
  const readAtMs = Date.now();
  const resetOrder = report.rows
    .filter((row) => row.subscription.status === 'available'
      && Number.isFinite(row.subscription.resetsAt) && row.subscription.resetsAt > readAtMs
      && Number.isFinite(row.subscription.remainingPercent) && row.subscription.remainingPercent > 0)
    .sort((a, b) => (a.subscription.status === 'available' ? a.subscription.resetsAt : Infinity)
      - (b.subscription.status === 'available' ? b.subscription.resetsAt : Infinity)
      || `${a.provider}/${a.accountName}`.localeCompare(`${b.provider}/${b.accountName}`));
  if (resetOrder.length > 0) lines.push(`  리셋 순서: ${resetOrder.map((row) => `${row.provider}/${safeUsageAccountName(row.accountName)}`).join(' → ')}`);
  const redCodexHomes = report.rows.filter((row) => row.codexHomeHealth?.status === 'red');
  for (const row of redCodexHomes) {
    const h = row.codexHomeHealth!;
    lines.push(`  ⛔ RED codexHome (${safeUsageAccountName(row.accountName)}): ${h.reason} (${h.home})`);
  }
  return lines.join('\n');
}

function safeUsageAccountName(name: string): string {
  return name.replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ');
}

function formatRow(row: AccountUsageRow): string {
  const credits = formatCreditsCell(row.credits);
  const window = formatCreditsWindow(row.credits);
  const resetsIn = formatWindowResetsIn(row.credits);
  const resetCredits = formatResetCreditExpiryCell(row.resetCredits);
  const subscription = formatSubscriptionCell(row.subscription);
  const token = row.token ? `  — token ${row.token.home} access exp=${row.token.accessExpiresAt ?? 'unknown'} · last_refresh=${row.token.lastRefresh ?? 'unknown'}` : '';
  return `  ${row.provider.padEnd(10)} ${safeUsageAccountName(row.accountName).padEnd(11)} ${String(row.accountCount).padEnd(8)} ${credits.padEnd(20)} ${window.padEnd(26)} ${resetsIn.padEnd(22)} ${resetCredits.padEnd(36)} ${subscription}${row.note ? `  — ${row.note}` : ''}${token}${formatCodexHomeSignals(row.signals)}`;
}

function formatResetCreditExpiryCell(expiry: ResetCreditExpiryAxis): string {
  switch (expiry.status) {
    case 'not-applicable': return 'not-applicable';
    case 'unavailable': return `unavailable (${expiry.detail})`;
    case 'none': return 'none';
    case 'unknown-expiry': return `available${expiry.tickets ? ` x${expiry.tickets}` : ''} expiry=unknown`;
    // KEYS-PROACTIVE-REFRESH: «reset-credit» in the cell — 11-28 the bare «expires=» was read as the login token's expiry.
    case 'available': return `available reset-credit${expiry.tickets ? ` x${expiry.tickets}` : ''} expires=${expiry.expiresAt}${expiry.hasUnknownExpiry ? ' +unknown' : ''}`;
    case 'expiring-soon': return `EXPIRING-SOON reset-credit${expiry.tickets ? ` x${expiry.tickets}` : ''} expires=${expiry.expiresAt}${expiry.hasUnknownExpiry ? ' +unknown' : ''}`;
    case 'expired': return `EXPIRED reset-credit expires=${expiry.expiresAt}${expiry.hasUnknownExpiry ? ' +unknown' : ''}`;
  }
}

function formatCreditsCell(credits: CreditAxis): string {
  if (credits.status !== 'ok') return credits.status;
  if (credits.periodType === 'extra-usage') return `${credits.used ?? 0} cr`;
  if (credits.usedPercent === null) return 'unknown';
  // 선불 달러 — 퍼센트만으로는 «얼마 남았나»를 못 읽는다.
  if (credits.periodType === 'prepaid-usd' && credits.balance !== null) return `${credits.usedPercent}% ($${credits.balance} left)`;
  return `${credits.usedPercent}%`;
}

function formatCreditsWindow(credits: CreditAxis): string {
  if (credits.status !== 'ok') return '—';
  if (credits.periodType === 'prepaid-usd') return 'prepaid (창 없음)';
  if (credits.periodType === 'extra-usage') return 'extra-usage (잔액)';
  const type = credits.periodType ?? '—';
  if (credits.periodStart && credits.periodEnd) {
    return `${type} ${credits.periodStart.slice(0, 10)}~${credits.periodEnd.slice(0, 10)}`;
  }
  return `${type} unknown`;
}

/**
 * 「이 창이 «언제» 풀리나」 — 사람이 「언제 다시 쓸 수 있나」를 읽는 칸.
 *
 * ⛔ 창 끝을 «날짜»로만 보이면 사람이 남은 시간을 «머리로 계산»해야 한다(대표 2026-08-19 지적).
 *   ⇒ 남은 시간을 «값으로» 낸다.
 * ⛔ 그리고 「모른다」와 「이미 지났다」를 «다른 값»으로 낸다 —
 *   창 끝이 없으면 unknown 이고, 지났으면 그 사실을 말한다(다음 조회에 갱신될 값이므로).
 */
export function formatWindowResetsIn(credits: CreditAxis, nowMs: number = Date.now()): string {
  if (credits.status !== 'ok') return '—';
  if (credits.periodType === 'prepaid-usd' || credits.periodType === 'extra-usage') return 'n/a (리셋 없음)';
  const end = credits.periodEnd ? Date.parse(credits.periodEnd) : Number.NaN;
  if (!Number.isFinite(end)) return 'unknown';
  const remainMs = end - nowMs;
  if (remainMs <= 0) return 'elapsed (재조회 필요)';
  const hours = Math.floor(remainMs / 3_600_000);
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  const minutes = Math.floor((remainMs % 3_600_000) / 60_000);
  if (days > 0) return `${days}d ${restHours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function isValidEpochMs(value: number): boolean {
  return isPositiveFinite(value) && isValidDateMs(value);
}

function isValidDateMs(value: number): boolean {
  return Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
}

function formatSubscriptionCell(subscription: SubscriptionAxis): string {
  if (subscription.status === 'unavailable') {
    if (subscription.reason === 'not-a-subscription') return 'not-applicable (선불)';
    return `unavailable (${subscription.reason})`;
  }
  return `available remaining=${subscription.remainingPercent}% ${subscription.windowKind}`;
}
