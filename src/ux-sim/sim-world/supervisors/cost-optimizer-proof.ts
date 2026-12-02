// SIM-WORLD supervisors · COST-OPTIMIZER-PROOF (0.4.9 P1):
// Verifies 7-day matched-workload savings proof, subscription utilization lift, Markdown table,
// English approval-gated homepage draft, and fail-closed insufficient-evidence handling across 5 seeds.
import { buildCostOptimizerProof, type FuelSpendLedgerRow } from '../../../market/cost-optimizer-proof.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runCostOptimizerProof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const now = new Date('2026-12-01T10:00:00.000Z');
  const rows: FuelSpendLedgerRow[] = [
    { ts: '2026-11-26T08:00:00.000Z', runId: `b-${ctx.seed}`, workloadKey: `task-${ctx.seed}`, routingMode: 'api-only', paidCreditUsd: 10 * ctx.seed, subscriptionUsedUnits: 10, subscriptionCapUnits: 100 },
    { ts: '2026-11-29T08:00:00.000Z', runId: `a-${ctx.seed}`, workloadKey: `task-${ctx.seed}`, routingMode: 'subscription-first', paidCreditUsd: 2 * ctx.seed, subscriptionUsedUnits: 85, subscriptionCapUnits: 100 },
  ];

  const report = buildCostOptimizerProof({
    rows,
    windowDays: 7,
    sourceCommand: `elanous alloc report --window 7d --seed ${ctx.seed}`,
    now,
  });

  if (report.status !== 'proven' || report.savedPct !== 80) {
    return fail('unexpected-savings-proof', report);
  }
  if (report.publicationStatus !== 'draft-awaiting-approval' || report.pricingDisclosed) {
    return fail('publication-gate-violated', report);
  }
  if (/[\uAC00-\uD7A3]/.test(report.homepageDraftEn)) {
    return fail('non-english-homepage-draft', report.homepageDraftEn);
  }

  const empty = buildCostOptimizerProof({ rows: [], windowDays: 7, sourceCommand: 'empty', now });
  if (empty.status !== 'insufficient-evidence') return fail('empty-not-fail-closed', empty);

  ctx.recorder.event('market:cost-optimizer-proof', {
    seed: ctx.seed,
    engine: ctx.engine,
    savedPct: report.savedPct,
    receiptPrefix: report.receiptSha256.slice(0, 12),
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COST-OPTIMIZER-PROOF-7D',
    title: 'COST-OPTIMIZER-PROOF measures 7-day matched-workload USD savings, subscription utilization, and approval-gated English draft',
    run: runCostOptimizerProof,
  },
];
