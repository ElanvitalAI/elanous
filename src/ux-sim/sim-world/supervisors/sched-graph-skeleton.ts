// SIM-WORLD supervisors · SCHED-GRAPH-SKELETON (0.4.7 P2 · TC)
// Proves the standard 6-stage scheduled graph skeleton across 5 seeds:
// - denied phase -> `skipped` receipt
// - unmet preconditions -> `hold` receipt
// - zero effect -> retry 1 -> HITL `effect-anomaly` receipt, with operator card on 3 consecutive anomaly days.
import { join, resolve } from 'node:path';
import {
  defaultSchedGraphSkeletonPolicyPath,
  loadSchedGraphSkeletonPolicy,
  runScheduledGraphSkeleton,
} from '../../../graph-runner/sched-graph-skeleton.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_PATH = defaultSchedGraphSkeletonPolicyPath(REPO);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneSchedGraphSkeleton(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const stateRoot = join(ctx.universeRoot, `sched-skeleton-s${seed}`);
  const ledgerPath = join(stateRoot, 'receipts.jsonl');
  const policy = loadSchedGraphSkeletonPolicy(POLICY_PATH);
  const graphId = `sim-maint-s${seed}`;

  // Branch 1: skipped
  const skipped = await runScheduledGraphSkeleton({
    graphId,
    runId: `skip-${seed}`,
    stateRoot,
    policy,
    phase: seed % 2 === 0 ? 'gate-window' : 'hard-rehearsal',
    checkPreconditions: () => ({ met: true }),
    executeRun: () => ({ effectCount: 1 }),
    receiptLedgerPath: ledgerPath,
  });
  if (skipped.branch !== 'skipped') return fail('branch-skipped-failed', JSON.stringify(skipped));

  // Branch 2: hold
  const hold = await runScheduledGraphSkeleton({
    graphId,
    runId: `hold-${seed}`,
    stateRoot,
    policy,
    phase: 'dev-normal',
    checkPreconditions: () => ({ met: false, reason: `missing-input-${seed}` }),
    executeRun: () => ({ effectCount: 1 }),
    receiptLedgerPath: ledgerPath,
  });
  if (hold.branch !== 'hold') return fail('branch-hold-failed', JSON.stringify(hold));

  // Branch 3: effect-anomaly over 3 consecutive days -> retry 1 -> HITL -> card on day 3
  let cardsRaised = 0;
  for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    const anom = await runScheduledGraphSkeleton({
      graphId,
      runId: `anom-${seed}-${day}`,
      stateRoot,
      policy,
      phase: 'dev-normal',
      checkPreconditions: () => ({ met: true }),
      executeRun: () => ({ effectCount: 0 }),
      onRaiseAnomalyCard: () => { cardsRaised += 1; },
      receiptLedgerPath: ledgerPath,
      now: () => new Date(`${day}T04:00:00.000Z`),
    });
    if (anom.branch !== 'effect-anomaly' || anom.retries !== 1 || !anom.hitlRaised) {
      return fail('branch-anomaly-failed', JSON.stringify(anom));
    }
  }
  if (cardsRaised !== 1) return fail('anomaly-card-count-mismatch', `cardsRaised=${cardsRaised}`);

  const receipts = readReceiptRows(ledgerPath);
  const branches = new Set(receipts.map((r) => String(r.branch)));
  if (!branches.has('skipped') || !branches.has('hold') || !branches.has('effect-anomaly')) {
    return fail('missing-branch-receipts', JSON.stringify([...branches]));
  }

  ctx.recorder.event('sup:sched-graph-skeleton', {
    seed,
    engine: ctx.engine,
    receipts: receipts.length,
    branches: [...branches].sort(),
    cardsRaised,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SCHED-GRAPH-SKELETON',
    title: 'SCHED-GRAPH-SKELETON: skipped, hold, and 3-day effect-anomaly branches emit durable receipts across 5 seeds',
    run: sceneSchedGraphSkeleton,
  },
];
