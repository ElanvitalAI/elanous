// MKT-ATTRACTIVENESS-PATH (0.4.13 P2) — 6-tier attractiveness scores modeled as graph nodes
// with causal event-chain edge path explanations («why this score») and shock-adjusted cross-rank.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { AttractivenessSignal } from './attractiveness-read.js';

export const ATTRACTIVENESS_TIER_KEYS = [
  'macro',
  'cycle',
  'company',
  'flow',
  'sentiment',
  'cross_asset_regime',
] as const;
export type AttractivenessTierKey = (typeof ATTRACTIVENESS_TIER_KEYS)[number];

export interface AttractivenessPathPolicy {
  readonly version: 1;
  readonly weights: Readonly<Record<AttractivenessTierKey, number>>;
  readonly buyMin: number;
  readonly sellMax: number;
  readonly shockCap: number;
  readonly scoreMin: number;
  readonly scoreMax: number;
}

export interface AttractivenessShockInput {
  readonly eventId: string;
  readonly tier: AttractivenessTierKey;
  readonly path: readonly string[];
  readonly delta: number;
  readonly etaDays: number;
  readonly evidenceRef: string;
}

export interface AssetAttractivenessInput {
  readonly symbol: string;
  readonly assetClass: string;
  readonly baseTierScores: Readonly<Record<AttractivenessTierKey, number>>;
  readonly shocks?: readonly AttractivenessShockInput[];
}

export interface AttractivenessTierGraphNode {
  readonly nodeId: string;
  readonly tier: AttractivenessTierKey;
  readonly weight: number;
  readonly baseScore: number;
  readonly shockDelta: number;
  readonly adjustedScore: number;
  readonly weightedContribution: number;
  readonly causalPaths: readonly string[];
}

export interface AttractivenessGraphEdge {
  readonly from: string;
  readonly to: string;
  readonly relation: 'shocks' | 'contributes_to';
  readonly deltaOrWeight: number;
  readonly evidenceRef?: string;
}

export interface AssetAttractivenessPathReport {
  readonly symbol: string;
  readonly assetClass: string;
  readonly baseTotalScore: number;
  readonly totalScore: number;
  readonly shockNetDelta: number;
  readonly signal: AttractivenessSignal;
  readonly tierNodes: readonly AttractivenessTierGraphNode[];
  readonly graphEdges: readonly AttractivenessGraphEdge[];
  readonly explanations: readonly string[];
  readonly canonicalHash: string;
}

export interface CrossAssetRankEntry {
  readonly symbol: string;
  readonly assetClass: string;
  readonly baseRank: number;
  readonly shockedRank: number;
  readonly rankDelta: number;
  readonly baseTotalScore: number;
  readonly totalScore: number;
  readonly shockNetDelta: number;
  readonly signal: AttractivenessSignal;
  readonly topDrivers: readonly string[];
}

export interface CrossAssetRankReport {
  readonly ranked: readonly CrossAssetRankEntry[];
  readonly reports: readonly AssetAttractivenessPathReport[];
  readonly canonicalHash: string;
}

export const DEFAULT_ATTRACTIVENESS_PATH_POLICY_PATH = join(
  resolve(import.meta.dir, '../..'),
  'graphs/policies/mkt-attractiveness-path.yaml',
);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function reqFinite(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`mkt-attractiveness-path policy: ${label} must be a finite number`);
  }
  return v;
}

/** Parse and validate graphs/policies/mkt-attractiveness-path.yaml (fail-closed). */
export function parseAttractivenessPathPolicy(yamlText: string): AttractivenessPathPolicy {
  const raw = parseYaml(yamlText) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) {
    throw new Error('mkt-attractiveness-path policy: version must be 1');
  }
  const tiersRaw = (raw.tiers ?? {}) as Record<string, unknown>;
  const weights = {} as Record<AttractivenessTierKey, number>;
  let sum = 0;
  for (const key of ATTRACTIVENESS_TIER_KEYS) {
    const w = reqFinite(tiersRaw[key], `tiers.${key}`);
    if (w <= 0) throw new Error(`mkt-attractiveness-path policy: tiers.${key} must be > 0`);
    weights[key] = w;
    sum += w;
  }
  if (Math.abs(sum - 1) > 0.001) {
    throw new Error(`mkt-attractiveness-path policy: tier weights must sum to 1 (got ${round2(sum)})`);
  }
  const sig = (raw.signal_thresholds ?? {}) as Record<string, unknown>;
  return {
    version: 1,
    weights,
    buyMin: reqFinite(sig.buy_min, 'signal_thresholds.buy_min'),
    sellMax: reqFinite(sig.sell_max, 'signal_thresholds.sell_max'),
    shockCap: reqFinite(raw.shock_cap, 'shock_cap'),
    scoreMin: reqFinite(raw.score_min, 'score_min'),
    scoreMax: reqFinite(raw.score_max, 'score_max'),
  };
}

export function loadAttractivenessPathPolicy(
  path = DEFAULT_ATTRACTIVENESS_PATH_POLICY_PATH,
): AttractivenessPathPolicy {
  if (!existsSync(path)) throw new Error(`mkt-attractiveness-path policy missing: ${path}`);
  return parseAttractivenessPathPolicy(readFileSync(path, 'utf8'));
}

/** Evaluate 6-tier attractiveness scores as graph nodes with deterministic causal path explanations. */
export function evaluateAttractivenessWithPath(
  input: AssetAttractivenessInput,
  policy: AttractivenessPathPolicy,
): AssetAttractivenessPathReport {
  const symbol = input.symbol.trim().toUpperCase();
  const scoreNodeId = `score:${symbol}`;
  const orderedShocks = [...(input.shocks ?? [])].sort(
    (a, b) => a.tier.localeCompare(b.tier) || a.eventId.localeCompare(b.eventId) || a.path.join('>').localeCompare(b.path.join('>')),
  );

  const tierNodes: AttractivenessTierGraphNode[] = [];
  const graphEdges: AttractivenessGraphEdge[] = [];
  const explanations: string[] = [];

  let baseTotal = 0;
  let adjustedTotal = 0;

  for (const tier of ATTRACTIVENESS_TIER_KEYS) {
    const weight = policy.weights[tier];
    const baseScore = clamp(round2(input.baseTierScores[tier]), policy.scoreMin, policy.scoreMax);
    const tierShocks = orderedShocks.filter((s) => s.tier === tier);
    const rawShockSum = tierShocks.reduce((acc, s) => acc + s.delta, 0);
    const shockDelta = round2(clamp(rawShockSum, -policy.shockCap, policy.shockCap));
    const adjustedScore = clamp(round2(baseScore + shockDelta), policy.scoreMin, policy.scoreMax);
    const weightedContribution = round2(adjustedScore * weight);

    baseTotal += baseScore * weight;
    adjustedTotal += adjustedScore * weight;

    const nodeId = `tier:${symbol}:${tier}`;
    const causalPaths: string[] = [];

    for (const shock of tierShocks) {
      const chain = shock.path.join(' -> ');
      const sign = shock.delta >= 0 ? '+' : '';
      const line = `[${tier}] ${chain} (${sign}${round2(shock.delta)}, eta ${shock.etaDays}d, ref:${shock.evidenceRef})`;
      causalPaths.push(line);
      explanations.push(line);
      graphEdges.push({
        from: shock.eventId,
        to: nodeId,
        relation: 'shocks',
        deltaOrWeight: round2(shock.delta),
        evidenceRef: shock.evidenceRef,
      });
    }

    graphEdges.push({
      from: nodeId,
      to: scoreNodeId,
      relation: 'contributes_to',
      deltaOrWeight: weight,
    });

    tierNodes.push({
      nodeId,
      tier,
      weight,
      baseScore,
      shockDelta,
      adjustedScore,
      weightedContribution,
      causalPaths,
    });
  }

  const baseTotalScore = round2(baseTotal);
  const totalScore = round2(adjustedTotal);
  const shockNetDelta = round2(totalScore - baseTotalScore);
  const signal: AttractivenessSignal = totalScore >= policy.buyMin
    ? 'BUY'
    : totalScore <= policy.sellMax
      ? 'SELL'
      : 'HOLD';

  const payload = {
    symbol,
    assetClass: input.assetClass,
    baseTotalScore,
    totalScore,
    shockNetDelta,
    signal,
    tierNodes,
    graphEdges,
    explanations,
  };
  const canonicalHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { ...payload, canonicalHash };
}

/** Compute shock-adjusted cross-asset ranking with baseRank -> shockedRank deltas and causal drivers. */
export function rankCrossAssetWithShocks(
  assets: readonly AssetAttractivenessInput[],
  policy: AttractivenessPathPolicy,
): CrossAssetRankReport {
  const reports = assets
    .map((asset) => evaluateAttractivenessWithPath(asset, policy))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));

  const baseOrder = [...reports].sort((a, b) => b.baseTotalScore - a.baseTotalScore || a.symbol.localeCompare(b.symbol));
  const shockedOrder = [...reports].sort((a, b) => b.totalScore - a.totalScore || a.symbol.localeCompare(b.symbol));

  const baseRankMap = new Map(baseOrder.map((r, idx) => [r.symbol, idx + 1] as const));
  const ranked: CrossAssetRankEntry[] = shockedOrder.map((r, idx) => {
    const shockedRank = idx + 1;
    const baseRank = baseRankMap.get(r.symbol)!;
    return {
      symbol: r.symbol,
      assetClass: r.assetClass,
      baseRank,
      shockedRank,
      rankDelta: baseRank - shockedRank,
      baseTotalScore: r.baseTotalScore,
      totalScore: r.totalScore,
      shockNetDelta: r.shockNetDelta,
      signal: r.signal,
      topDrivers: r.explanations,
    };
  });

  const canonicalHash = createHash('sha256').update(JSON.stringify({ ranked, reports })).digest('hex');
  return { ranked, reports, canonicalHash };
}
