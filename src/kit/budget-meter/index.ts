// kit/budget-meter — BUDGET-INTO-KIT-METER (0.4.3 P2 · canonical single budget-metering & guard kit).
// Unifies:
//   - Allocation lease ledger + metering + budget advisor (`src/allocation/*`) — canonical truth
//   - Monthly USD cap / auto-fallback evaluator (promoted from `src/budget-guard/budget-guard.ts`)
//
// 세 얼굴:
//   관측 = `foldAllocations` · `budgetView` · `meteringKpi` · `evaluateBudget` · `meterBudgetSnapshot`
//   판단 근거 = single allocation lease ledger + tier-gated `router.budget_alerts` (fail-closed)
//   수복과 인계 = `adviseBudget` · `reclaimExpired` · `reconcileMetering` · `recommendedFallback`
import type { BudgetUserConfig, ModelTier } from '../../model-tier/types.js';
import type { MembershipResolver } from '../../plugins/smart-router/consumer.js';
import { authorizeRouterFeatureAtEntry } from '../../plugins/smart-router/full-wire.js';
import { createMemberTierStore, memberTierResolver } from '../../members/tier-store.js';
import { adviseBudget, type AdvisorHost } from '../../allocation/advisor.js';
import { grant, grantLlm, meterHost, reclaimExpired, release, type AllocDeps } from '../../allocation/alloc.js';
import {
  allocSummaryLine,
  budgetView,
  byPeriod,
  byPurpose,
  byWho,
  foldAllocations,
  meteringKpi,
  type AllocUsageSnapshot,
} from '../../allocation/fold.js';
import { DEFAULT_ALLOC_POLICY, effectivePolicy } from '../../allocation/policy.js';
import { reconcileMetering } from '../../allocation/reconcile.js';
import type { AllocBudgetPolicy } from '../../allocation/alloc-events.js';
import { readResourceLedger } from '../../resource-ledger/resource-ledger.js';

export {
  adviseBudget,
  allocSummaryLine,
  budgetView,
  byPeriod,
  byPurpose,
  byWho,
  DEFAULT_ALLOC_POLICY,
  effectivePolicy,
  foldAllocations,
  grant,
  grantLlm,
  meterHost,
  meteringKpi,
  reclaimExpired,
  reconcileMetering,
  release,
  type AdvisorHost,
  type AllocBudgetPolicy,
  type AllocDeps,
  type AllocUsageSnapshot,
};

export {
  appendVmSpendRow,
  judgeVmStartBudget,
  loadVmBudgetPolicy,
  parseVmBudgetPolicy,
  readMonthlyVmSpendKrw,
  sumMonthlyVmSpendKrw,
  VM_BUDGET_POLICY_PATH,
  vmSpendLedgerPath,
  vmSpendRowKrw,
  type VmBudgetCard,
  type VmBudgetJudgment,
  type VmBudgetPolicy,
  type VmSpendRow,
  type VmStartBudgetRequest,
} from './vm-monthly-cap.js';

export type BudgetStatus = 'ok' | 'warning' | 'cap-exceeded';

export interface BudgetEvaluation {
  status: BudgetStatus;
  /** monthSoFarUsd / cap * 100. `null` when no cap is set. Capped at 999 for compact UI strings. */
  percent: number | null;
  monthlyUsdCap?: number;
  recommendedFallback?: ModelTier;
  notifyAtPct: number;
  readonly alertsDenied?: {
    readonly feature: 'router.budget_alerts';
    readonly reason: string;
    readonly entry: string;
    readonly tierSource: string;
  };
}

export const defaultFallbackTier: ModelTier = 'budget';
export const defaultNotifyAtPct = 80; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (M3-1 default 80% warn threshold)

const maxDisplayPercent = 999; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (compact UI percent cap)
const maxPct = 100; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (percentage upper bound)

export interface EvaluateBudgetOpts {
  budget: BudgetUserConfig | undefined;
  monthSoFarUsd: number;
  readonly membership?: MembershipResolver;
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return defaultNotifyAtPct;
  if (v < 0) return 0;
  if (v > maxPct) return maxPct;
  return v;
}

/** Pure monthly USD budget-guard evaluator shared by daemon API, PWA modal, and advisor callers. */
export function evaluateBudget(opts: EvaluateBudgetOpts): BudgetEvaluation {
  const budget = opts.budget ?? {};
  const cap = budget.monthlyUsdCap;
  const notifyAtPct = clampPct(budget.notifyAtPct ?? defaultNotifyAtPct);
  const fallback = budget.fallbackTier ?? defaultFallbackTier;
  const monthSoFar = Math.max(0, opts.monthSoFarUsd);

  if (cap === undefined || cap <= 0) {
    return {
      status: 'ok',
      percent: null,
      notifyAtPct,
    };
  }

  const rawPercent = (monthSoFar / cap) * maxPct;
  const percent = Math.min(maxDisplayPercent, Math.round(rawPercent * 10) / 10); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  const grantRes = authorizeRouterFeatureAtEntry('router.budget_alerts', opts.membership ?? memberTierResolver(createMemberTierStore()));
  if (!grantRes.allowed) {
    return {
      status: 'ok',
      percent,
      monthlyUsdCap: cap,
      notifyAtPct,
      alertsDenied: {
        feature: 'router.budget_alerts',
        reason: grantRes.reason,
        entry: grantRes.entry,
        tierSource: grantRes.tierSource,
      },
    };
  }
  const warnAt = cap * (notifyAtPct / maxPct);

  if (monthSoFar >= cap) {
    return {
      status: 'cap-exceeded',
      percent,
      monthlyUsdCap: cap,
      recommendedFallback: fallback,
      notifyAtPct,
    };
  }
  if (monthSoFar >= warnAt) {
    return {
      status: 'warning',
      percent,
      monthlyUsdCap: cap,
      recommendedFallback: fallback,
      notifyAtPct,
    };
  }
  return {
    status: 'ok',
    percent,
    monthlyUsdCap: cap,
    notifyAtPct,
  };
}

export interface UnifiedBudgetSnapshot {
  readonly at: string;
  readonly summaryLine: string;
  readonly view: ReturnType<typeof budgetView>;
  readonly kpi: ReturnType<typeof meteringKpi>;
  readonly guard: BudgetEvaluation;
}

/** Single read across allocation lease ledger + monthly USD budget guard. */
export function meterBudgetSnapshot(input: {
  readonly ledgerPath: string;
  readonly now: Date;
  readonly snapshot: AllocUsageSnapshot | null;
  readonly budget?: BudgetUserConfig;
  readonly monthSoFarUsd?: number;
  readonly membership?: MembershipResolver;
}): UnifiedBudgetSnapshot {
  const events = readResourceLedger(input.ledgerPath);
  const folded = foldAllocations(events, input.now);
  const policy = effectivePolicy(events);
  const view = budgetView(folded, policy, input.snapshot, input.now);
  const kpi = meteringKpi(folded);
  const summaryLine = allocSummaryLine(folded, policy, input.snapshot, input.now);
  const guard = evaluateBudget({
    budget: input.budget,
    monthSoFarUsd: input.monthSoFarUsd ?? 0,
    ...(input.membership ? { membership: input.membership } : {}),
  });
  return {
    at: input.now.toISOString(),
    summaryLine,
    view,
    kpi,
    guard,
  };
}
