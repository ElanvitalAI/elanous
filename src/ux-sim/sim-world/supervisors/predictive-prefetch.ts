// SIM-WORLD supervisors · PREDICTIVE-PREFETCH (0.4.7 P1 · OP/claude)
// Proves branch-prediction prefetch lifecycle across 5 seeds:
// - hand finishes -> next-cell bundle prepared (doneCriterion, refs, briefCard, recallHints)
// - hit -> start latency reduced; different cell chosen -> bundle cleanly discarded with bounded cost
// - aggregate hitRate KPI >= policy.hitRateKpiTarget (0.6) and mispredict cost never breaches cap.
import { resolve } from 'node:path';
import {
  createPredictivePrefetchEngine,
  defaultPredictivePrefetchPolicyPath,
  loadPredictivePrefetchPolicy,
  type CellCandidate,
} from '../../../kit/predictive-prefetch/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_PATH = defaultPredictivePrefetchPolicyPath(REPO);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function scenePredictivePrefetch(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadPredictivePrefetchPolicy(POLICY_PATH);
  let clockMs = Date.parse('2026-12-01T13:00:00Z') + seed * 10_000;
  const engine = createPredictivePrefetchEngine({ policy, now: () => clockMs });
  const handSeat = `HAND-SIM-${seed}`;
  const coldMs = 12_000;

  // 4 predicted hits + 1 different-cell misprediction -> 0.8 hit rate >= 0.6 KPI target, 1 clean discard
  for (let i = 1; i <= 5; i += 1) {
    const candidates: CellCandidate[] = [
      {
        id: `CELL-S${seed}-${i}`,
        priority: 'P0',
        release: '0.4.7',
        owner: 'OP/claude',
        ready: true,
        doneCriterion: `proof-${seed}-${i}`,
        refs: [`cell:CELL-S${seed}-${i}`],
      },
      {
        id: `CELL-S${seed}-ALT-${i}`,
        priority: 'P1',
        release: '0.4.7',
        owner: 'OP/claude',
        ready: true,
      },
    ];
    const prep = engine.prepareForHand({
      handSeat,
      candidates,
      preferredOwner: 'OP/claude',
      recallHints: [`lesson-s${seed}-${i}`],
    });
    if (!prep.prepared || !prep.bundle) {
      return fail('prefetch-not-prepared', `step=${i} reason=${prep.reason}`);
    }
    clockMs += 1_000;
    const chosen = i === 5 ? `CELL-S${seed}-ALT-${i}` : `CELL-S${seed}-${i}`;
    const res = engine.claimCell({ handSeat, chosenCellId: chosen, coldStartLatencyMs: coldMs });
    if (i < 5 && (res.outcome !== 'hit' || res.startLatencyMs >= coldMs)) {
      return fail('expected-hit-latency-reduction', `step=${i} res=${JSON.stringify(res)}`);
    }
    if (i === 5 && res.outcome !== 'discarded') {
      return fail('expected-discard-on-miss', `step=${i} res=${JSON.stringify(res)}`);
    }
  }

  const stats = engine.kpi();
  if (!stats.meetsHitRateKpi || stats.discardedCount !== 1 || stats.budgetBreached || stats.totalSavedLatencyMs <= 0) {
    return fail('kpi-contract-failed', JSON.stringify(stats));
  }

  ctx.recorder.event('sup:predictive-prefetch', {
    seed,
    engine: ctx.engine,
    preparedCount: stats.preparedCount,
    hits: stats.hits,
    discardedCount: stats.discardedCount,
    hitRate: stats.hitRate,
    totalSavedLatencyMs: stats.totalSavedLatencyMs,
    mispredictCostUsd: stats.mispredictCostUsd,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'PREDICTIVE-PREFETCH',
    title: 'PREDICTIVE-PREFETCH: prepare bundle on hand completion, reduce latency on hit, discard cleanly on miss across 5 seeds',
    run: scenePredictivePrefetch,
  },
];
