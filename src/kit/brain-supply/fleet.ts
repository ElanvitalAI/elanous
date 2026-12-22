import { cellDifficulty } from '../../seat/model-by-difficulty.js';
import { liveMixWeights, mixedOrder } from '../resource-facts/llm-mix.js';
import type { SupplyContract } from './index.js';

type Goal = { id: string; goal: string; cellId?: string; brain?: string; brains?: readonly string[]; deliverable?: string;
  files?: string[]; pastFailures?: number; priority?: string; difficulty?: string };

/** Group only identical draws. Keep the entire tier for ping failover and preserve inherited relay leases. */
export function fleetBrainRequest(g: Goal, batchBrain: string | undefined, contract: SupplyContract,
  weights = liveMixWeights) {
  const shape = g.deliverable ? 'document' : 'code';
  const brain = g.brain ?? batchBrain;
  if (brain || g.deliverable || !contract.fleet) return { shape, ...(brain ? { brain } : {}) };
  const cellId = g.cellId ?? g.id;
  // CAPSULE-BRAIN-BY-DOOR: HQ's brain door already chose for this host, in order — the worker pings, it does not draw again.
  if (g.brains?.length) return { shape, tierLadder: [...g.brains] };
  const words = new Set([cellId, g.goal, g.priority, g.difficulty].join(' ').toLowerCase().split(/[^a-z0-9]+/u));
  const { tiers } = contract.fleet;
  const tier = (['hard', 'medium', 'easy'] as const).find(t =>
    g.difficulty === t || tiers[t]?.some(word => words.has(word)))
    ?? cellDifficulty({ cellId, paths: g.files ?? [], priorAttempts: g.pastFailures }).tier;
  const mix = weights(`hand-${tier}`);
  // The hand mix row names catalog routes. Never ping a payer whose window is closed.
  const eligible = Object.keys(mix ?? {}).filter(name => (mix?.[name] ?? 0) > 0);
  const tierLadder = mixedOrder(eligible, id => id, mix ?? {}, g.id).order;
  return { shape, tier, tierLadder };
}
