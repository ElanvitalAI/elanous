// ELAN-HSC-POOL-3 — bounded signal planner door over canonical hematopoiesis policy and planHematopoiesis.
import {
  lineageTarget,
  loadStemPolicy,
  planHematopoiesis,
  requestsFor,
  stemPolicyFrom,
  type Differentiation,
  type LineageDecl,
  type PlanInput,
  type PoolPlan,
  type StemCell,
  type StemJob,
  type StemPolicy,
} from './index.js';
import { parseAndValidateHematopoiesisPolicy } from './policy.js';

export {
  lineageTarget,
  loadStemPolicy,
  planHematopoiesis,
  requestsFor,
  stemPolicyFrom,
};
export type {
  Differentiation,
  LineageDecl,
  PlanInput,
  PoolPlan,
  StemCell,
  StemJob,
  StemPolicy,
};

export interface LineagePlanSummary {
  readonly current: number;
  readonly busy: number;
  readonly target: number;
  readonly spawned: number;
  readonly shrunkIds: readonly string[];
}

export interface BoundedPoolPlan {
  readonly plan: PoolPlan;
  readonly heavyLineages: readonly string[];
  readonly heavyTargetTotal: number;
  readonly totalSpawned: number;
  readonly idleShrunk: number;
  readonly byLineage: Readonly<Record<string, LineagePlanSummary>>;
}

function assertFiniteSignals(signals: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  for (const [key, value] of Object.entries(signals)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`Invalid cytokine signal ${key}: expected finite number >= 0`);
    }
  }
  return signals;
}

/**
 * Plans bounded pool changes from demand signals and current pool state using the canonical
 * `planHematopoiesis` engine. Fails closed on non-finite or negative demand signals.
 */
export function planBoundedPoolChanges(
  input: Omit<PlanInput, 'policy'> & { readonly policy?: StemPolicy },
): BoundedPoolPlan {
  const policy = input.policy ?? parseAndValidateHematopoiesisPolicy().stem;
  const signals = assertFiniteSignals(input.signals);
  const plan = planHematopoiesis({ ...input, policy, signals });
  const shrunkSet = new Set(plan.shrink);
  const eligible = (c: StemCell): boolean => policy.hosts.includes(c.hostClass) && !policy.refuseHosts.includes(c.hostClass);
  const usable = input.cells.filter(eligible);
  const byLineage: Record<string, LineagePlanSummary> = {};
  for (const lineage of Object.keys(policy.lineages)) {
    const mine = usable.filter((c) => c.lineage === lineage);
    const spawned = plan.spawn.find((s) => s.lineage === lineage)?.n ?? 0;
    const shrunkIds = mine.filter((c) => shrunkSet.has(c.id)).map((c) => c.id);
    byLineage[lineage] = {
      current: mine.length,
      busy: mine.filter((c) => c.jobs > 0).length,
      target: plan.targets[lineage] ?? 0,
      spawned,
      shrunkIds,
    };
  }
  const heavyLineages = Object.keys(policy.lineages).filter((l) => l !== 'stem');
  const heavyTargetTotal = heavyLineages.reduce((sum, l) => sum + (plan.targets[l] ?? 0), 0);
  const totalSpawned = plan.spawn.reduce((sum, s) => sum + s.n, 0);
  return {
    plan,
    heavyLineages,
    heavyTargetTotal,
    totalSpawned,
    idleShrunk: plan.shrink.length,
    byLineage,
  };
}
