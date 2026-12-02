// SUBSCRIPTION-ADVISOR-SAVINGS-FU — 주 1회 구독 조언 전달(Pro+ 게이트 ⊕ 7일 멱등 원장).
//
// 경계:
//   - 무료 등급(free)은 원장·스냅숏 조회 전에 fail-closed 거부(router.subscription_advisor_monthly).
//   - 직전 전달 성공 시각으로부터 7일(WEEK_WINDOW_MS) 미만이면 중복 전달하지 않는다.
//   - 전달(deliver)이 실패(false 또는 throw)하면 원장을 갱신하지 않아 다음 주기에 재시도한다.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { authorizeRouterFeature, envMembershipResolver } from '../plugins/smart-router/consumer.js';
import { adviseSubscriptions, type SubscriptionAdvisorReport } from './subscription-advisor.js';
import {
  WEEK_WINDOW_MS,
  subscriptionAdvisorLedgerInput,
  type SubscriptionAdvisorLedgerDeps,
  type SubscriptionAdvisorLedgerInput,
} from './subscription-advisor-ledger.js';

export interface WeeklyAdvisorDeliveryLedger {
  readonly version: 1;
  readonly lastDeliveredAtMs: number;
  readonly lastRecommendationCount: number;
  readonly groundedMonthlySavingsUsd: number | null;
}

export interface WeeklyAdvisorDeliveryDeps extends SubscriptionAdvisorLedgerDeps {
  /** 전달 원장 파일 경로(기본 stateDir/subscription-advisor-weekly.json). */
  readonly ledgerPath: string;
  /** Pro+ 등급 판독 심(기본 envMembershipResolver). */
  readonly membership?: () => string | null | undefined;
  /** 실제 전달 싱크(예: sendOutbound · 메일 · 채널). false 반환 시 실패로 취급. */
  readonly deliver: (markdown: string, report: SubscriptionAdvisorReport, observed: SubscriptionAdvisorLedgerInput['observed']) => boolean | void | Promise<boolean | void>;
}

export type WeeklyAdvisorDeliveryResult =
  | { readonly delivered: false; readonly reason: `denied:${string}` }
  | { readonly delivered: false; readonly reason: 'already-delivered-this-week'; readonly lastDeliveredAtMs: number; readonly nextDueAtMs: number }
  | { readonly delivered: false; readonly reason: 'delivery-failed'; readonly error?: string; readonly report: SubscriptionAdvisorReport }
  | { readonly delivered: true; readonly deliveredAtMs: number; readonly report: SubscriptionAdvisorReport; readonly observed: SubscriptionAdvisorLedgerInput['observed'] };

function readDeliveryLedger(path: string): WeeklyAdvisorDeliveryLedger | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<WeeklyAdvisorDeliveryLedger>;
    if (parsed.version !== 1 || typeof parsed.lastDeliveredAtMs !== 'number' || !Number.isFinite(parsed.lastDeliveredAtMs)) return null;
    return {
      version: 1,
      lastDeliveredAtMs: parsed.lastDeliveredAtMs,
      lastRecommendationCount: typeof parsed.lastRecommendationCount === 'number' ? parsed.lastRecommendationCount : 0,
      groundedMonthlySavingsUsd: typeof parsed.groundedMonthlySavingsUsd === 'number' ? parsed.groundedMonthlySavingsUsd : null,
    };
  } catch {
    return null;
  }
}

function writeDeliveryLedger(path: string, record: WeeklyAdvisorDeliveryLedger): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  renameSync(temp, path);
}

/**
 * 주 1회 구독 조언 전달(SUBSCRIPTION-ADVISOR-SAVINGS-FU).
 * Pro+ 인가 → 7일 멱등 원장 확인 → 원장+비용(#39502) 집계 → 조언 생성 → 전달 → 성공 시에만 원장 기록.
 */
export async function deliverWeeklySubscriptionAdvice(deps: WeeklyAdvisorDeliveryDeps): Promise<WeeklyAdvisorDeliveryResult> {
  const grant = authorizeRouterFeature('router.subscription_advisor_monthly', {
    currentTier: deps.membership ?? envMembershipResolver().currentTier,
  });
  if (!grant.allowed) {
    return { delivered: false, reason: `denied:${grant.reason}` };
  }
  const nowMs = (deps.now ?? Date.now)();
  const prior = readDeliveryLedger(deps.ledgerPath);
  if (prior && nowMs - prior.lastDeliveredAtMs >= 0 && nowMs - prior.lastDeliveredAtMs < WEEK_WINDOW_MS) {
    return {
      delivered: false,
      reason: 'already-delivered-this-week',
      lastDeliveredAtMs: prior.lastDeliveredAtMs,
      nextDueAtMs: prior.lastDeliveredAtMs + WEEK_WINDOW_MS,
    };
  }
  const ledgerInput = subscriptionAdvisorLedgerInput(deps);
  const report = adviseSubscriptions({ ...ledgerInput, now: () => nowMs });
  try {
    const ok = await deps.deliver(report.weeklySummaryMd, report, ledgerInput.observed);
    if (ok === false) {
      return { delivered: false, reason: 'delivery-failed', report };
    }
  } catch (error) {
    return {
      delivered: false,
      reason: 'delivery-failed',
      error: error instanceof Error ? error.message : String(error),
      report,
    };
  }
  writeDeliveryLedger(deps.ledgerPath, {
    version: 1,
    lastDeliveredAtMs: nowMs,
    lastRecommendationCount: report.recommendations.length,
    groundedMonthlySavingsUsd: report.groundedMonthlySavingsUsd ?? null,
  });
  return { delivered: true, deliveredAtMs: nowMs, report, observed: ledgerInput.observed };
}

export function defaultWeeklyAdvisorLedgerPath(stateRoot: string): string {
  return join(stateRoot, 'subscription-advisor-weekly.json');
}
