// MKT-ONTO-MACRO-NODES (0.4.13 P1) — Macro ontology nodes (country · currency · commodity),
// edge meta.half_life_days decay, hypothesis -> confirmed promotion, and cap:store contract `kg.propagate@1`.

import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import {
  addEdge,
  getEdges,
  nodeId,
  upsertNode,
  type EdgeHypothesisStatus,
  type KgEdge,
  type NodeKind,
} from './kg-store.js';

export const KG_PROPAGATE_CONTRACT = 'kg.propagate@1' as const;
export const MACRO_ONTOLOGY_NODE_KINDS: readonly NodeKind[] = ['country', 'currency', 'commodity'] as const;

export interface KgPropagateRequest {
  readonly seedNodeId: string;
  /** +1 = tightening/positive shock on seed (e.g. FOMC rate hike), -1 = easing/negative shock. */
  readonly shockDirection: 1 | -1;
  readonly shockMagnitude?: number;
  readonly maxDepth?: number;
  readonly elapsedDays?: number;
  readonly includeHypotheses?: boolean;
}

export interface KgPropagationImpact {
  readonly targetNodeId: string;
  readonly dir: 'up' | 'down';
  readonly magnitude: number;
  readonly eta: number;
  readonly path: readonly string[];
  readonly edgeIds: readonly string[];
  readonly statuses: readonly EdgeHypothesisStatus[];
  readonly effectiveHalfLifeDays: number | null;
}

export interface KgPropagateResult {
  readonly contract: typeof KG_PROPAGATE_CONTRACT;
  readonly seedNodeId: string;
  readonly shockDirection: 1 | -1;
  readonly elapsedDays: number;
  readonly impacts: readonly KgPropagationImpact[];
  readonly canonicalHash: string;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function edgeStatus(edge: KgEdge): EdgeHypothesisStatus {
  const s = edge.meta?.status;
  if (s === 'hypothesis' || s === 'confirmed' || s === 'refuted') return s;
  return 'confirmed';
}

function edgeHalfLife(edge: KgEdge): number | null {
  const h = edge.meta?.half_life_days;
  return typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : null;
}

/**
 * Seed the canonical FOMC -> USDKRW -> KR foreign flow -> KR large-cap (+ US/KR country & GOLD commodity)
 * macro ontology chain for deterministic propagation tests and replays.
 */
export function seedFomcKrwMacroChain(db: Database, validAt: string): {
  readonly seedNodeId: string;
  readonly krwNodeId: string;
  readonly foreignFlowNodeId: string;
  readonly largeCapNodeId: string;
  readonly goldNodeId: string;
  readonly hypothesisEdgeId: string;
} {
  const fomcId = nodeId('policy', 'fomc-rate');
  const usId = nodeId('country', 'US');
  const krId = nodeId('country', 'KR');
  const krwId = nodeId('currency', 'USDKRW');
  const goldId = nodeId('commodity', 'GOLD');
  const foreignFlowId = nodeId('macro', 'kr-foreign-flow');
  const largeCapId = nodeId('sector', 'kr-largecap');

  const nodes: Array<{ id: string; kind: NodeKind; market: 'US' | 'KR' | 'GLOBAL'; name: string; aliases: string[] }> = [
    { id: fomcId, kind: 'policy', market: 'US', name: 'FOMC Policy Rate', aliases: ['FOMC', 'Fed Funds'] },
    { id: usId, kind: 'country', market: 'US', name: 'United States', aliases: ['US', 'USA'] },
    { id: krId, kind: 'country', market: 'KR', name: 'South Korea', aliases: ['KR', 'Korea'] },
    { id: krwId, kind: 'currency', market: 'KR', name: 'USD/KRW Exchange Rate', aliases: ['USDKRW', 'KRW'] },
    { id: goldId, kind: 'commodity', market: 'GLOBAL', name: 'Gold Spot', aliases: ['XAUUSD', 'GOLD'] },
    { id: foreignFlowId, kind: 'macro', market: 'KR', name: 'KOSPI Foreign Net Flow', aliases: ['kr-foreign'] },
    { id: largeCapId, kind: 'sector', market: 'KR', name: 'KR Large-Cap Equities', aliases: ['KOSPI200'] },
  ];
  for (const n of nodes) {
    upsertNode(db, { ...n, firstSeen: validAt, lastSeen: validAt });
  }

  // FOMC hike (+1) -> USDKRW up (+0.85, lag 1d, half-life 14d, confirmed)
  addEdge(db, {
    src: fomcId,
    dst: krwId,
    relation: 'causes',
    weight: 0.85,
    leadLag: 1,
    confidence: 0.9,
    validAt,
    sourceRef: 'seed:fomc-krw',
    extractedBy: 'seed',
    meta: { half_life_days: 14, status: 'confirmed' },
  });

  // USDKRW up -> KR foreign net flow down (-0.75, lag 2d, half-life 10d, confirmed)
  addEdge(db, {
    src: krwId,
    dst: foreignFlowId,
    relation: 'affects',
    weight: -0.75,
    leadLag: 2,
    confidence: 0.85,
    validAt,
    sourceRef: 'seed:fomc-krw',
    extractedBy: 'seed',
    meta: { half_life_days: 10, status: 'confirmed' },
  });

  // KR foreign net flow -> KR large-cap equities (+0.8, lag 1d, half-life 7d, confirmed)
  addEdge(db, {
    src: foreignFlowId,
    dst: largeCapId,
    relation: 'affects',
    weight: 0.8,
    leadLag: 1,
    confidence: 0.85,
    validAt,
    sourceRef: 'seed:fomc-krw',
    extractedBy: 'seed',
    meta: { half_life_days: 7, status: 'confirmed' },
  });

  // FOMC hike -> Gold spot down (-0.5, lag 1d, half-life 21d, initially hypothesis -> promotable to confirmed)
  const hypothesisEdgeId = addEdge(db, {
    src: fomcId,
    dst: goldId,
    relation: 'correlates',
    weight: -0.5,
    leadLag: 1,
    confidence: 0.6,
    validAt,
    sourceRef: 'seed:fomc-krw',
    extractedBy: 'seed',
    meta: { half_life_days: 21, status: 'hypothesis' },
  });

  // Country structural anchors
  addEdge(db, {
    src: usId,
    dst: fomcId,
    relation: 'belongs_to',
    weight: 1,
    leadLag: 0,
    confidence: 1,
    validAt,
    sourceRef: 'seed:fomc-krw',
    extractedBy: 'seed',
    meta: { half_life_days: 365, status: 'confirmed' },
  });
  addEdge(db, {
    src: krId,
    dst: krwId,
    relation: 'belongs_to',
    weight: 1,
    leadLag: 0,
    confidence: 1,
    validAt,
    sourceRef: 'seed:fomc-krw',
    extractedBy: 'seed',
    meta: { half_life_days: 365, status: 'confirmed' },
  });

  return {
    seedNodeId: fomcId,
    krwNodeId: krwId,
    foreignFlowNodeId: foreignFlowId,
    largeCapNodeId: largeCapId,
    goldNodeId: goldId,
    hypothesisEdgeId,
  };
}

/**
 * Deterministic `cap:store` contract `kg.propagate@1`:
 * propagates a directional shock from `seedNodeId` across active ontology edges, computing
 * `{ dir, eta, path, magnitude }` with optional `meta.half_life_days` exponential decay.
 */
export function propagateKgShock(db: Database, req: KgPropagateRequest): KgPropagateResult {
  const maxDepth = req.maxDepth ?? 4;
  const elapsedDays = req.elapsedDays ?? 0;
  const includeHypotheses = req.includeHypotheses ?? false;
  const baseMagnitude = req.shockMagnitude ?? 1;

  interface QueueItem {
    readonly nodeId: string;
    readonly signedValue: number;
    readonly eta: number;
    readonly path: readonly string[];
    readonly edgeIds: readonly string[];
    readonly statuses: readonly EdgeHypothesisStatus[];
    readonly halfLives: readonly number[];
  }

  const bestByTarget = new Map<string, KgPropagationImpact>();
  const queue: QueueItem[] = [
    {
      nodeId: req.seedNodeId,
      signedValue: req.shockDirection * baseMagnitude,
      eta: 0,
      path: [req.seedNodeId],
      edgeIds: [],
      statuses: [],
      halfLives: [],
    },
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.path.length - 1 >= maxDepth) continue;

    const outgoing = getEdges(db, { src: cur.nodeId, activeOnly: true })
      .filter((e) => {
        const st = edgeStatus(e);
        if (st === 'refuted') return false;
        if (st === 'hypothesis' && !includeHypotheses) return false;
        return typeof e.weight === 'number' && e.weight !== 0;
      })
      .sort((a, b) => a.dst.localeCompare(b.dst) || a.relation.localeCompare(b.relation) || (a.id ?? '').localeCompare(b.id ?? ''));

    for (const edge of outgoing) {
      if (cur.path.includes(edge.dst)) continue;
      const halfLife = edgeHalfLife(edge);
      const decay = elapsedDays > 0 && halfLife !== null ? Math.pow(0.5, elapsedDays / halfLife) : 1;
      const nextSigned = cur.signedValue * (edge.weight ?? 0) * decay;
      if (nextSigned === 0) continue;

      const nextEta = cur.eta + (edge.leadLag ?? 0);
      const nextPath = [...cur.path, edge.dst];
      const nextEdgeIds = [...cur.edgeIds, edge.id ?? ''];
      const nextStatuses = [...cur.statuses, edgeStatus(edge)];
      const nextHalfLives = halfLife !== null ? [...cur.halfLives, halfLife] : cur.halfLives;
      const effectiveHalfLifeDays = nextHalfLives.length > 0 ? Math.min(...nextHalfLives) : null;

      const impact: KgPropagationImpact = {
        targetNodeId: edge.dst,
        dir: nextSigned >= 0 ? 'up' : 'down',
        magnitude: round4(Math.abs(nextSigned)),
        eta: nextEta,
        path: nextPath,
        edgeIds: nextEdgeIds,
        statuses: nextStatuses,
        effectiveHalfLifeDays,
      };

      const prev = bestByTarget.get(edge.dst);
      if (
        !prev
        || impact.magnitude > prev.magnitude
        || (impact.magnitude === prev.magnitude && impact.path.join('>') < prev.path.join('>'))
      ) {
        bestByTarget.set(edge.dst, impact);
      }

      queue.push({
        nodeId: edge.dst,
        signedValue: nextSigned,
        eta: nextEta,
        path: nextPath,
        edgeIds: nextEdgeIds,
        statuses: nextStatuses,
        halfLives: nextHalfLives,
      });
    }
  }

  const impacts = [...bestByTarget.values()].sort((a, b) => a.eta - b.eta || a.targetNodeId.localeCompare(b.targetNodeId));
  const canonicalPayload = JSON.stringify({
    contract: KG_PROPAGATE_CONTRACT,
    seedNodeId: req.seedNodeId,
    shockDirection: req.shockDirection,
    elapsedDays,
    impacts,
  });
  const canonicalHash = createHash('sha256').update(canonicalPayload).digest('hex');

  return {
    contract: KG_PROPAGATE_CONTRACT,
    seedNodeId: req.seedNodeId,
    shockDirection: req.shockDirection,
    elapsedDays,
    impacts,
    canonicalHash,
  };
}
