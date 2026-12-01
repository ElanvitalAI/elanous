// Compatibility facade — canonical implementation lives in `src/kit/budget-meter/index.ts` (BUDGET-INTO-KIT-METER).
export {
  defaultFallbackTier as DEFAULT_FALLBACK_TIER,
  defaultNotifyAtPct as DEFAULT_NOTIFY_AT_PCT,
  evaluateBudget,
  type BudgetEvaluation,
  type BudgetStatus,
  type EvaluateBudgetOpts,
} from '../kit/budget-meter/index.js';
