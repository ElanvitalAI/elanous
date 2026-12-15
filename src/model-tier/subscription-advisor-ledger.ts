// SUBSCRIPTION-ADVISOR-PROACTIVE r6(JUD-B #126283 / OP #126295) — 조언자를 실제 원장에 연결하는 어댑터.
//
// 원천(이미 구조화돼 «디스크에» 있는 것만 · 네트워크 0):
//   · llm-usage 원장 행(LogStore query 심) — billingProvider × billing=subscription 호출 수를
//     주간(7일)·월간(30일) 창으로 센다. 계정 칸이 없는 행은 account=null(지어 넣지 않는다).
//   · harness.window-account refused(reason=all-exhausted) 이벤트 — 관측된 «풀 전체 선택 거절» 순간(provider 구분).
//     ⛔ 이것은 계정 창 소진 수가 아니다 — pickWindowAccount 는 eligible 창 부재때도 같은 reason 을 내고
//     거절마다 로그가 쌓인다(JUD-B #126547). 관측한 의미 그대로 «선택 거절 수»로만 세고 계정 usage 에 붙이지 않는다.
//   · readAccountWindowSnapshot(forceShadow) — 창 remaining 스냅숏(core-advisor-wiring 과 같은 제공자).
//
// ⛔ 가격 미관측 — monthlyPriceUsd 는 null(등급간 가격표 비공개 · JUD-B #125712 estRatio=null 과 같은 계약).

import type { AcpQuotaObservation } from '../budget/types.js';
import { readAccountWindowSnapshot } from './account-window-snapshot.js';
import { ACP_BRAIN_PROVIDERS, LLM_USAGE_STALE_MS, acpWindowRows, readLlmUsageSnapshot, type LlmUsageSnapshot } from '../statusline/sources/llm-usage.js';
import type { LogQuery, LogStoreRow } from '../mss/logging/log-store.js';
import type { SubscriptionPlanPricing, SubscriptionUsage, SubscriptionWindow } from './subscription-advisor.js';

export interface SubscriptionAdvisorLedgerDeps {
  /** llm-usage 원장 읽기 심(usage-cli 의 readRunLogs 와 같은 형태). */
  readonly readRunLogs: (query: LogQuery) => LogStoreRow[];
  /** 창 스냅숏 심(제품 제공자 그대로 · 시험은 스텁). */
  readonly readSnapshot?: typeof readAccountWindowSnapshot;
  readonly now?: () => number;
  /** 집계 대상 provider(기본 openai-codex — 현재 창 데이터가 있는 유일한 provider). */
  readonly provider?: string;
  /** SUBSCRIPTION-ADVISOR-SAVINGS-FU: 근거 있는 플랜 가격표(provider 키). 미제공 시 금액 비공개 유지. */
  readonly planPricing?: Readonly<Record<string, SubscriptionPlanPricing>>;
  /** ACP-PARITY-FUEL-LEDGER(SUB-QUOTA-SENSE): 사용량 스냅숏 심(<state>/status/llm-usage.json — #42189 가 claude·agy `/usage` 창을
   *  싣는 그 파일) · 기본 = 파일 읽기 · 시험은 스텁. */
  readonly readUsageSnapshot?: () => LlmUsageSnapshot | null;
}

/** ACP 두뇌(claude · agy)의 원장 provider 이름 — llm-usage 행의 billingProvider(`acp:<backend>` · billingRouteForProvider)와 같다. */
const acpLedgerProvider = (brain: string): string => `acp:${brain}`;

/** SUB-QUOTA-SENSE: 스냅숏의 ACP 창 → 조언자 창. 스냅숏이 낡았으면(LLM_USAGE_STALE_MS) remaining 은 «모름»(합성 금지 → 제안 제외). */
export function acpSubscriptionWindows(snapshot: LlmUsageSnapshot | null, nowMs: number): SubscriptionWindow[] {
  if (!snapshot) return [];
  const fresh = nowMs - snapshot.ts <= LLM_USAGE_STALE_MS;
  return acpWindowRows(snapshot.accounts).map((r) => ({
    provider: acpLedgerProvider(r.brain),
    account: r.key,
    ...(fresh && r.usedPercent !== null ? { remaining: Math.max(0, Math.min(1, (100 - r.usedPercent) / 100)) } : {}),
    ...(fresh && r.usedPercent !== null && r.resetsAt !== undefined ? { resetsAtMs: r.resetsAt } : {}),
  }));
}

export interface SubscriptionAdvisorCostLedgerSummary {
  /** #39502 비용 원장에서 실측된 최근 30일 비용 합계(USD). */
  readonly measuredMonthlyUsd: number;
  /** cost.kind === 'known' | 'actual' 호출 수. */
  readonly knownCostCalls: number;
  /** cost.kind === 'unknown' 또는 비용 미기록 호출 수(#39502). */
  readonly unknownCostCalls: number;
}

interface QuotaLedgerKey {
  readonly provider: string;
  readonly account: string | null;
  readonly pool: string | null;
  readonly window: string | null;
}

interface QuotaLedgerRow extends QuotaLedgerKey {
  status?: AcpQuotaObservation['status'];
  observedAtMs?: number;
  remainingPercent?: number;
  resetsAtMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface SubscriptionAdvisorLedgerInput {
  readonly windows: readonly SubscriptionWindow[];
  readonly usage: readonly SubscriptionUsage[];
  /** 집계에 쓴 원장 관측치(영수용 — «얼마나 읽었나»의 정직한 수). */
  readonly observed: {
    readonly weeklyCalls: number;
    readonly monthlyCalls: number;
    /** 관측된 «provider 전체 선택 거절(all-exhausted)» 수 — 계정 창 소진 수가 아님(JUD-B #126547 mustFix2). */
    readonly weeklyAllExhaustedRefusals: number;
    readonly monthlyAllExhaustedRefusals: number;
    /** #39502 비용 원장 연결 집계(실측 비용 + 미측정 호출 수). */
    readonly costLedger?: SubscriptionAdvisorCostLedgerSummary;
    readonly quotaLedger?: readonly QuotaLedgerRow[];
  };
}

export const WEEK_WINDOW_MS = 7 * 86_400_000;
export const MONTH_WINDOW_MS = 30 * 86_400_000;

interface UsageRowShape {
  readonly billingProvider?: unknown;
  readonly billing?: unknown;
  readonly account?: unknown;
  readonly pool?: unknown;
  readonly window?: unknown;
  readonly inputTokens?: unknown;
  readonly outputTokens?: unknown;
  readonly cost?: { readonly kind?: unknown; readonly usd?: unknown } | null;
}

function parseUsageRow(row: LogStoreRow): UsageRowShape | null {
  if (row.event !== 'llm-usage') return null;
  try {
    return row.data ? JSON.parse(row.data) as UsageRowShape : null;
  } catch { return null; }
}

/** ACP quota and usage share a key only when the source identifies the same account, pool and window. */
function acpQuotaLedger(
  snapshot: LlmUsageSnapshot | null,
  usageRows: readonly LogStoreRow[],
  nowMs: number,
): QuotaLedgerRow[] {
  const rows = new Map<string, QuotaLedgerRow>();
  const key = ({ provider, account, pool, window }: QuotaLedgerKey) => JSON.stringify([provider, account, pool, window]);
  for (const source of snapshot?.accounts ?? []) {
    if (!ACP_BRAIN_PROVIDERS.includes(source.provider)) continue;
    for (const observation of Array.isArray(source.quotaObservations) ? source.quotaObservations : []) {
      if (!observation || typeof observation !== 'object') continue;
      const { account, pool, window, status } = observation;
      if (typeof account !== 'string' || !(pool === null || typeof pool === 'string')
        || !(window === null || typeof window === 'string') || !['ok', 'unknown', 'error'].includes(status)) continue;
      const entry: QuotaLedgerRow = {
        provider: acpLedgerProvider(source.provider), account, pool, window, status,
        observedAtMs: Number.isFinite(observation.observedAtMs) ? observation.observedAtMs : snapshot!.ts,
      };
      if (observation.status === 'ok' && Number.isFinite(observation.remainingPercent)) {
        entry.remainingPercent = observation.remainingPercent;
        if (Number.isFinite(observation.resetsAtMs)) entry.resetsAtMs = observation.resetsAtMs;
      }
      rows.set(key(entry), entry);
    }
  }

  const providers = new Set(ACP_BRAIN_PROVIDERS.map(acpLedgerProvider));
  const label = (value: unknown) => typeof value === 'string' && value.length > 0 ? value : null;
  const tokens = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  for (const row of usageRows) {
    if (row.ts_ms < nowMs - MONTH_WINDOW_MS || row.ts_ms > nowMs) continue;
    const usage = parseUsageRow(row);
    if (!usage || usage.billing !== 'subscription' || typeof usage.billingProvider !== 'string' || !providers.has(usage.billingProvider)) continue;
    const { inputTokens, outputTokens } = usage;
    if (!tokens(inputTokens) && !tokens(outputTokens)) continue;
    const identity = { provider: usage.billingProvider, account: label(usage.account), pool: label(usage.pool), window: label(usage.window) };
    const id = identity.account && identity.pool && identity.window ? key(identity) : `unattributed:${key(identity)}`;
    const entry: QuotaLedgerRow = rows.get(id) ?? identity;
    if (tokens(inputTokens)) entry.inputTokens = (entry.inputTokens ?? 0) + inputTokens;
    if (tokens(outputTokens)) entry.outputTokens = (entry.outputTokens ?? 0) + outputTokens;
    rows.set(id, entry);
  }
  return [...rows.values()];
}

function isSubscriptionCall(row: LogStoreRow, provider: string): boolean {
  const parsed = parseUsageRow(row);
  return parsed?.billingProvider === provider && parsed?.billing === 'subscription';
}

/** #39502 비용 원장 연결 — 최근 30일 llm-usage 행에서 실측 비용과 unknown 비용 호출을 정직하게 분리 집계. */
export function summarizeCostLedgerForProvider(
  rows: readonly LogStoreRow[],
  nowMs: number,
  provider = 'openai-codex',
): SubscriptionAdvisorCostLedgerSummary {
  let measuredMonthlyUsd = 0;
  let knownCostCalls = 0;
  let unknownCostCalls = 0;
  for (const row of rows) {
    const parsed = parseUsageRow(row);
    if (!parsed || parsed.billingProvider !== provider) continue;
    const age = nowMs - row.ts_ms;
    if (age < 0 || age > MONTH_WINDOW_MS) continue;
    const cost = parsed.cost;
    const kind = cost?.kind;
    const usd = cost?.usd;
    if ((kind === 'known' || kind === 'actual') && typeof usd === 'number' && Number.isFinite(usd) && usd >= 0) {
      measuredMonthlyUsd += usd;
      knownCostCalls += 1;
    } else {
      unknownCostCalls += 1;
    }
  }
  return {
    measuredMonthlyUsd: Math.round(measuredMonthlyUsd * 10_000) / 10_000,
    knownCostCalls,
    unknownCostCalls,
  };
}

function isWindowExhaustion(row: LogStoreRow, provider: string): boolean {
  if (row.category !== 'harness.window-account' || row.event !== 'refused') return false;
  try {
    const parsed = row.data ? (JSON.parse(row.data) as { reason?: unknown; provider?: unknown }) : null;
    // 관측 의미 보존: provider 구분 + reason=all-exhausted 거절만. 계정 usage 부착은 하지 않는다(JUD-B #126547).
    return parsed?.reason === 'all-exhausted' && parsed?.provider === provider;
  } catch { return false; }
}

/** llm-usage 원장 행 → 구독(provider) 축 사용량(호출 수만 실측 · 가격은 미관측 null). */
export function subscriptionUsageFromLedgerRows(
  rows: readonly LogStoreRow[],
  nowMs: number,
  provider = 'openai-codex',
): SubscriptionUsage[] {
  let weekly = 0;
  let monthly = 0;
  for (const row of rows) {
    if (!isSubscriptionCall(row, provider)) continue;
    const age = nowMs - row.ts_ms;
    if (age <= MONTH_WINDOW_MS) monthly += 1;
    if (age >= 0 && age <= WEEK_WINDOW_MS) weekly += 1;
  }
  if (monthly === 0) return []; // 30일 관측 0 = 사용량 행 없음(0으로 합성하지 않는다)
  // terra r1 mustFix ②(PR 39662 r2) — 이 행은 provider급 총량(계정 미구분 관측)이다: 계정 창 소진을
  // 관측한 적이 없으므로 소진 수에 0을 심지 않고 null(미측정)로 낸다. 0을 심으면 조언자가 «창 소진 0»
  // 실측으로 하향을 권고한다(0 오판 — subscription-advisor-ledger.test.ts 종단 단언).
  return [{ provider, account: null, weeklyWindowExhaustions: null, monthlyWindowExhaustions: null, monthlyPriceUsd: null, monthlyCalls: monthly }];
}

/** harness.window-account refused(all-exhausted) 공급자별 선택 거절 수 — 관측된 거절마다 1(전환이 아님 · 계정 소진 수 아님). */
export function countAllExhaustedSelectionRefusals(rows: readonly LogStoreRow[], nowMs: number, provider: string): { weekly: number; monthly: number } {
  let weekly = 0;
  let monthly = 0;
  for (const row of rows) {
    if (!isWindowExhaustion(row, provider)) continue;
    const age = nowMs - row.ts_ms;
    if (age <= MONTH_WINDOW_MS) monthly += 1;
    if (age >= 0 && age <= WEEK_WINDOW_MS) weekly += 1;
  }
  return { weekly, monthly };
}

/** 제품 경로 어댑터 — 사용자가 치는 `elanous usage advisor` 가 이 함수로 조언자를 부른다. */
export function subscriptionAdvisorLedgerInput(deps: SubscriptionAdvisorLedgerDeps): SubscriptionAdvisorLedgerInput {
  const nowMs = (deps.now ?? Date.now)();
  const provider = deps.provider ?? 'openai-codex';
  const usageRows = deps.readRunLogs({ exactCategories: ['llm.usage'], events: ['llm-usage'], sinceMs: nowMs - MONTH_WINDOW_MS, limit: 10_000 });
  const exhaustionRows = deps.readRunLogs({ exactCategories: ['harness.window-account'], events: ['refused'], sinceMs: nowMs - MONTH_WINDOW_MS, limit: 10_000 });
  const refusals = countAllExhaustedSelectionRefusals(exhaustionRows, nowMs, provider);
  const snapshot = (deps.readSnapshot ?? readAccountWindowSnapshot)(provider, { forceShadow: true, now: () => nowMs });
  // 창 없는 후보도 통과(remaining=undefined «모름») — 조언자가 unknownWindowSubscriptions 로 세고 제안에서 뺀다(JUD-B #126547 mustFix1).
  const windows: SubscriptionWindow[] = (snapshot?.candidates ?? []).map((c) => ({
    provider: c.provider,
    account: c.account,
    ...(c.window !== undefined ? { remaining: c.window.remaining } : {}),
    ...(c.window !== undefined && c.window.resetsAtMs !== undefined ? { resetsAtMs: c.window.resetsAtMs } : {}),
  }));
  const costLedger = summarizeCostLedgerForProvider(usageRows, nowMs, provider);
  const pricing = deps.planPricing?.[provider];
  const base = subscriptionUsageFromLedgerRows(usageRows, nowMs, provider).map((row) => ({
    ...row,
    ...(costLedger.knownCostCalls > 0 ? { measuredMonthlyApiUsd: costLedger.measuredMonthlyUsd } : {}),
    ...(costLedger.unknownCostCalls > 0 ? { unpricedMonthlyCalls: costLedger.unknownCostCalls } : {}),
    ...(pricing ? { pricing, monthlyPriceUsd: pricing.currentMonthlyUsd } : {}),
  }));
  let weeklyCalls = 0;
  for (const row of usageRows) {
    if (!isSubscriptionCall(row, provider)) continue;
    const age = nowMs - row.ts_ms;
    if (age >= 0 && age <= WEEK_WINDOW_MS) weeklyCalls += 1;
  }
  // SUB-QUOTA-SENSE(ACP-PARITY-FUEL-LEDGER): the ACP brains' windows (the same snapshot rows the guardian fuel ledger reads) ⊕
  // their subscription calls (billingProvider acp:<brain>) — the advisor judges claude · agy like codex. No snapshot = no rows.
  const usageSnapshot = (deps.readUsageSnapshot ?? readLlmUsageSnapshot)();
  const acpWindows = acpSubscriptionWindows(usageSnapshot, nowMs).filter((w) => w.provider !== provider);
  const quotaLedger = acpQuotaLedger(usageSnapshot, usageRows, nowMs);
  const acpUsage = ACP_BRAIN_PROVIDERS.map(acpLedgerProvider).filter((p) => p !== provider).flatMap((p) => {
    const cost = summarizeCostLedgerForProvider(usageRows, nowMs, p);
    return subscriptionUsageFromLedgerRows(usageRows, nowMs, p).map((row) => ({
      ...row,
      ...(cost.knownCostCalls > 0 ? { measuredMonthlyApiUsd: cost.measuredMonthlyUsd } : {}),
      ...(cost.unknownCostCalls > 0 ? { unpricedMonthlyCalls: cost.unknownCostCalls } : {}),
      ...(deps.planPricing?.[p] ? { pricing: deps.planPricing[p], monthlyPriceUsd: deps.planPricing[p]!.currentMonthlyUsd } : {}),
    }));
  });
  // ⛔ 거절 수를 계정 usage 에 부착하지 않는다(JUD-B #126547) — observed 에만 관측치로 낸다.
  return {
    windows: [...windows, ...acpWindows],
    usage: [...base, ...acpUsage],
    observed: {
      weeklyCalls,
      monthlyCalls: base[0]?.monthlyCalls ?? 0,
      weeklyAllExhaustedRefusals: refusals.weekly,
      monthlyAllExhaustedRefusals: refusals.monthly,
      costLedger,
      ...(quotaLedger.length > 0 ? { quotaLedger } : {}),
    },
  };
}
