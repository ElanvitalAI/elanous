// PREDICTIVE-PREFETCH (0.4.7 P1 · OP/claude):
// Speculative next-cell context prefetch, pre-action recall, and speculative pregate planning.
// - Prepares context bundles (doneCriterion · resource pointers · instruction card · recall hints) before a hand finishes.
// - Measures start-latency reduction on prediction hits and cleanly discards bundles on misprediction.
// - Enforces rollback / misprediction cost ceilings strictly from graphs/policies/predictive-prefetch.yaml.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export type PrefetchStage = 'next_cell_bundle' | 'next_action_recall' | 'speculative_pregate';

export interface StageCostConfig {
  readonly enabled: boolean;
  readonly estimatedCostUsd: number;
  readonly savedStartLatencyMs: number;
}

export interface PredictivePrefetchPolicy {
  readonly version: number;
  readonly hitRateKpiTarget: number;
  readonly maxMispredictCostUsd: number;
  readonly maxMispredictBudgetWindowUsd: number;
  readonly maxPrefetchPerHand: number;
  readonly prefetchTtlMs: number;
  readonly stages: Readonly<Record<PrefetchStage, StageCostConfig>>;
}

export interface CellCandidate {
  readonly id: string;
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly release: string;
  readonly owner?: string;
  readonly ready: boolean;
  readonly doneCriterion?: string;
  readonly refs?: readonly string[];
  readonly briefCard?: string;
}

export interface PrefetchedContext {
  readonly doneCriterion: string;
  readonly refs: readonly string[];
  readonly briefCard: string;
  readonly recallHints: readonly string[];
}

export interface PrefetchBundle {
  readonly bundleId: string;
  readonly handSeat: string;
  readonly predictedCellId: string;
  readonly stage: PrefetchStage;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly estimatedCostUsd: number;
  readonly savedStartLatencyMs: number;
  readonly context: PrefetchedContext;
  state: 'prepared' | 'consumed' | 'discarded' | 'expired';
}

export interface PrepareResult {
  readonly prepared: boolean;
  readonly bundle?: PrefetchBundle;
  readonly reason?: 'no-candidate' | 'stage-disabled' | 'cost-exceeds-cap' | 'budget-cap-reached' | 'hand-cap-reached';
}

export interface ClaimEvaluation {
  readonly outcome: 'hit' | 'discarded' | 'cold';
  readonly chosenCellId: string;
  readonly bundleId?: string;
  readonly predictedCellId?: string;
  readonly startLatencyMs: number;
  readonly savedLatencyMs: number;
  readonly wastedCostUsd: number;
}

export interface PredictivePrefetchKpi {
  readonly preparedCount: number;
  readonly hits: number;
  readonly misses: number;
  readonly discardedCount: number;
  readonly hitRate: number;
  readonly hitRateTarget: number;
  readonly meetsHitRateKpi: boolean;
  readonly totalSavedLatencyMs: number;
  readonly avgLatencyReductionMs: number;
  readonly mispredictCostUsd: number;
  readonly maxMispredictBudgetWindowUsd: number;
  readonly budgetBreached: boolean;
}

export interface PrefetchEngineSnapshot {
  readonly schema: 1;
  readonly seq: number;
  readonly preparedCount: number;
  readonly hits: number;
  readonly misses: number;
  readonly discardedCount: number;
  readonly totalSavedLatencyMs: number;
  readonly mispredictCostUsd: number;
  readonly windowStartedAtMs?: number;
  readonly bundlesBySeat: Readonly<Record<string, readonly PrefetchBundle[]>>;
}

const MODULE_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const PRIORITY_RANK: Readonly<Record<'P0' | 'P1' | 'P2', number>> = { P0: 0, P1: 1, P2: 2 };

export function defaultPredictivePrefetchPolicyPath(repoRoot = MODULE_REPO_ROOT): string {
  return join(resolve(repoRoot), 'graphs', 'policies', 'predictive-prefetch.yaml');
}

function parseStage(raw: unknown, name: string): StageCostConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`predictive-prefetch policy missing stage '${name}'`);
  }
  const s = raw as Record<string, unknown>;
  const estimatedCostUsd = Number(s.estimated_cost_usd);
  const savedStartLatencyMs = Number(s.saved_start_latency_ms);
  if (!Number.isFinite(estimatedCostUsd) || estimatedCostUsd < 0) { // 출처: graphs/policies/predictive-prefetch.yaml
    throw new Error(`invalid estimated_cost_usd for stage '${name}'`);
  }
  if (!Number.isFinite(savedStartLatencyMs) || savedStartLatencyMs < 0) { // 출처: graphs/policies/predictive-prefetch.yaml
    throw new Error(`invalid saved_start_latency_ms for stage '${name}'`);
  }
  return {
    enabled: s.enabled === true,
    estimatedCostUsd,
    savedStartLatencyMs,
  };
}

export function loadPredictivePrefetchPolicy(
  policyPath = defaultPredictivePrefetchPolicyPath(),
): PredictivePrefetchPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
  const stagesRaw = raw.stages as Record<string, unknown> | undefined;
  if (!stagesRaw || typeof stagesRaw !== 'object') {
    throw new Error('predictive-prefetch policy missing stages map');
  }
  const hitRateKpiTarget = Number(raw.hit_rate_kpi_target);
  const maxMispredictCostUsd = Number(raw.max_mispredict_cost_usd);
  const maxMispredictBudgetWindowUsd = Number(raw.max_mispredict_budget_window_usd);
  const maxPrefetchPerHand = Number(raw.max_prefetch_per_hand);
  const prefetchTtlMs = Number(raw.prefetch_ttl_ms);

  return {
    version: Number(raw.version ?? 1),
    hitRateKpiTarget,
    maxMispredictCostUsd,
    maxMispredictBudgetWindowUsd,
    maxPrefetchPerHand,
    prefetchTtlMs,
    stages: {
      next_cell_bundle: parseStage(stagesRaw.next_cell_bundle, 'next_cell_bundle'),
      next_action_recall: parseStage(stagesRaw.next_action_recall, 'next_action_recall'),
      speculative_pregate: parseStage(stagesRaw.speculative_pregate, 'speculative_pregate'),
    },
  };
}

/** Deterministic next-cell predictor: ready cells sorted by priority, owner affinity, then release & id. */
export function predictNextCell(
  candidates: readonly CellCandidate[],
  opts: { readonly preferredOwner?: string; readonly excludeIds?: readonly string[] } = {},
): CellCandidate | null {
  const excluded = new Set(opts.excludeIds ?? []);
  const eligible = candidates.filter((c) => c.ready && !excluded.has(c.id));
  if (eligible.length === 0) return null;
  eligible.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    if (opts.preferredOwner) {
      const aMatch = a.owner === opts.preferredOwner ? 0 : 1;
      const bMatch = b.owner === opts.preferredOwner ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    const rDiff = a.release.localeCompare(b.release);
    if (rDiff !== 0) return rDiff;
    return a.id.localeCompare(b.id);
  });
  return eligible[0] ?? null;
}

export function createPredictivePrefetchEngine(deps: {
  readonly policy: PredictivePrefetchPolicy;
  readonly now?: () => number;
  readonly initialState?: PrefetchEngineSnapshot;
}) {
  const now = deps.now ?? Date.now;
  const init = deps.initialState;
  const activeBundles = new Map<string, PrefetchBundle[]>();
  if (init?.bundlesBySeat) {
    for (const [seat, list] of Object.entries(init.bundlesBySeat)) {
      if (Array.isArray(list)) {
        activeBundles.set(seat, list.map((b) => ({
          ...b,
          context: {
            ...b.context,
            refs: [...(b.context?.refs ?? [])],
            recallHints: [...(b.context?.recallHints ?? [])],
          },
        })));
      }
    }
  }
  let seq = init?.seq ?? 0;
  let preparedCount = init?.preparedCount ?? 0;
  let hits = init?.hits ?? 0;
  let misses = init?.misses ?? 0;
  let discardedCount = init?.discardedCount ?? 0;
  let totalSavedLatencyMs = init?.totalSavedLatencyMs ?? 0;
  let mispredictCostUsd = init?.mispredictCostUsd ?? 0;
  let windowStartedAtMs = init?.windowStartedAtMs ?? now();

  const rollWindowIfExpired = (currentMs: number): void => {
    if (deps.policy.prefetchTtlMs > 0 && currentMs - windowStartedAtMs >= deps.policy.prefetchTtlMs) {
      mispredictCostUsd = 0;
      windowStartedAtMs = currentMs;
    }
  };

  const pruneAllExpired = (currentMs: number): number => {
    let reservedUsd = 0;
    for (const [seat, list] of activeBundles.entries()) {
      const live: PrefetchBundle[] = [];
      for (const b of list) {
        if (b.state !== 'prepared') continue;
        if (currentMs >= b.expiresAtMs) {
          b.state = 'expired';
        } else {
          live.push(b);
          reservedUsd += b.estimatedCostUsd;
        }
      }
      activeBundles.set(seat, live);
    }
    return reservedUsd;
  };

  const pruneExpired = (handSeat: string, currentMs: number): PrefetchBundle[] => {
    const list = activeBundles.get(handSeat) ?? [];
    const live: PrefetchBundle[] = [];
    for (const b of list) {
      if (b.state !== 'prepared') continue;
      if (currentMs >= b.expiresAtMs) {
        b.state = 'expired';
      } else {
        live.push(b);
      }
    }
    activeBundles.set(handSeat, live);
    return live;
  };

  const prepareForHand = (input: {
    readonly handSeat: string;
    readonly candidates: readonly CellCandidate[];
    readonly preferredOwner?: string;
    readonly excludeIds?: readonly string[];
    readonly stage?: PrefetchStage;
    readonly recallHints?: readonly string[];
    readonly buildRecallHints?: (predicted: CellCandidate) => readonly string[];
  }): PrepareResult => {
    const stage: PrefetchStage = input.stage ?? 'next_cell_bundle';
    const stageCfg = deps.policy.stages[stage];
    if (!stageCfg.enabled) {
      return { prepared: false, reason: 'stage-disabled' };
    }
    if (stageCfg.estimatedCostUsd > deps.policy.maxMispredictCostUsd) {
      return { prepared: false, reason: 'cost-exceeds-cap' };
    }
    const currentMs = now();
    rollWindowIfExpired(currentMs);
    const reservedCostUsd = pruneAllExpired(currentMs);
    if (mispredictCostUsd + reservedCostUsd + stageCfg.estimatedCostUsd > deps.policy.maxMispredictBudgetWindowUsd) {
      return { prepared: false, reason: 'budget-cap-reached' };
    }
    const live = pruneExpired(input.handSeat, currentMs);
    if (live.length >= deps.policy.maxPrefetchPerHand) {
      return { prepared: false, reason: 'hand-cap-reached' };
    }
    const alreadyPreparedIds = live.map((b) => b.predictedCellId);
    const predicted = predictNextCell(input.candidates, {
      preferredOwner: input.preferredOwner,
      excludeIds: [...(input.excludeIds ?? []), ...alreadyPreparedIds],
    });
    if (!predicted) {
      return { prepared: false, reason: 'no-candidate' };
    }

    const resolvedRecallHints = input.buildRecallHints
      ? [...input.buildRecallHints(predicted)]
      : [...(input.recallHints ?? [])];

    seq += 1;
    preparedCount += 1;
    const bundle: PrefetchBundle = {
      bundleId: `pf-${seq}-${predicted.id}`,
      handSeat: input.handSeat,
      predictedCellId: predicted.id,
      stage,
      createdAtMs: currentMs,
      expiresAtMs: currentMs + deps.policy.prefetchTtlMs,
      estimatedCostUsd: stageCfg.estimatedCostUsd,
      savedStartLatencyMs: stageCfg.savedStartLatencyMs,
      context: {
        doneCriterion: predicted.doneCriterion ?? `complete ${predicted.id}`,
        refs: [...(predicted.refs ?? [`cell:${predicted.id}`])],
        briefCard: predicted.briefCard ?? `[${predicted.priority}] ${predicted.id} (${predicted.release})`,
        recallHints: resolvedRecallHints,
      },
      state: 'prepared',
    };
    live.push(bundle);
    activeBundles.set(input.handSeat, live);
    return { prepared: true, bundle };
  };

  const cancelPreparedBundle = (input: { readonly handSeat: string; readonly predictedCellId: string }): boolean => {
    const live = activeBundles.get(input.handSeat) ?? [];
    const idx = live.findIndex((b) => b.state === 'prepared' && b.predictedCellId === input.predictedCellId);
    if (idx < 0) return false;
    live.splice(idx, 1);
    activeBundles.set(input.handSeat, live);
    preparedCount = Math.max(0, preparedCount - 1);
    return true;
  };

  const claimCell = (input: {
    readonly handSeat: string;
    readonly chosenCellId: string;
    readonly coldStartLatencyMs: number;
  }): ClaimEvaluation => {
    const currentMs = now();
    rollWindowIfExpired(currentMs);
    const live = pruneExpired(input.handSeat, currentMs);
    if (live.length === 0) {
      return {
        outcome: 'cold',
        chosenCellId: input.chosenCellId,
        startLatencyMs: input.coldStartLatencyMs,
        savedLatencyMs: 0,
        wastedCostUsd: 0,
      };
    }

    const matchIdx = live.findIndex((b) => b.predictedCellId === input.chosenCellId);
    if (matchIdx >= 0) {
      const matched = live[matchIdx]!;
      matched.state = 'consumed';
      live.splice(matchIdx, 1);
      // Discard any other speculative bundles prepared for this hand on other cells.
      let wasted = 0;
      for (const other of live) {
        other.state = 'discarded';
        discardedCount += 1;
        wasted += other.estimatedCostUsd;
      }
      mispredictCostUsd = Number((mispredictCostUsd + wasted).toFixed(6));
      activeBundles.set(input.handSeat, []);

      hits += 1;
      const saved = Math.min(input.coldStartLatencyMs, matched.savedStartLatencyMs);
      totalSavedLatencyMs += saved;
      return {
        outcome: 'hit',
        chosenCellId: input.chosenCellId,
        bundleId: matched.bundleId,
        predictedCellId: matched.predictedCellId,
        startLatencyMs: Math.max(0, input.coldStartLatencyMs - saved),
        savedLatencyMs: saved,
        wastedCostUsd: wasted,
      };
    }

    // Misprediction: discard prepared bundles cleanly and account rollback cost.
    let wasted = 0;
    const primary = live[0]!;
    for (const bundle of live) {
      bundle.state = 'discarded';
      discardedCount += 1;
      wasted += bundle.estimatedCostUsd;
    }
    activeBundles.set(input.handSeat, []);
    misses += 1;
    mispredictCostUsd = Number((mispredictCostUsd + wasted).toFixed(6));

    return {
      outcome: 'discarded',
      chosenCellId: input.chosenCellId,
      bundleId: primary.bundleId,
      predictedCellId: primary.predictedCellId,
      startLatencyMs: input.coldStartLatencyMs,
      savedLatencyMs: 0,
      wastedCostUsd: wasted,
    };
  };

  const kpi = (): PredictivePrefetchKpi => {
    rollWindowIfExpired(now());
    const resolved = hits + misses;
    const hitRate = resolved > 0 ? hits / resolved : 0;
    return {
      preparedCount,
      hits,
      misses,
      discardedCount,
      hitRate,
      hitRateTarget: deps.policy.hitRateKpiTarget,
      meetsHitRateKpi: resolved > 0 && hitRate >= deps.policy.hitRateKpiTarget,
      totalSavedLatencyMs,
      avgLatencyReductionMs: hits > 0 ? totalSavedLatencyMs / hits : 0,
      mispredictCostUsd,
      maxMispredictBudgetWindowUsd: deps.policy.maxMispredictBudgetWindowUsd,
      budgetBreached: mispredictCostUsd > deps.policy.maxMispredictBudgetWindowUsd,
    };
  };

  const snapshot = (): PrefetchEngineSnapshot => {
    const bundlesBySeat: Record<string, PrefetchBundle[]> = {};
    for (const [seat, list] of activeBundles.entries()) {
      const open = list.filter((b) => b.state === 'prepared');
      if (open.length > 0) {
        bundlesBySeat[seat] = open.map((b) => ({
          ...b,
          context: { ...b.context, refs: [...b.context.refs], recallHints: [...b.context.recallHints] },
        }));
      }
    }
    return {
      schema: 1,
      seq,
      preparedCount,
      hits,
      misses,
      discardedCount,
      totalSavedLatencyMs,
      mispredictCostUsd,
      windowStartedAtMs,
      bundlesBySeat,
    };
  };

  return { prepareForHand, cancelPreparedBundle, claimCell, kpi, snapshot };
}
