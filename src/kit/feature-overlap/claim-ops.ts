// kit/feature-overlap/claim-ops — FEATURE-OVERLAP-AT-CLAIM (대표 11-29 22:0x · 22:3x «알림으로 해결될 일 아님 · 더 스마트하게»).
//
// S: even after the overlap map existed, claim assignment, pull scoring, push-time refresh, and landing order stayed blind
//    to overlap weight — two hands still claimed overlapping concepts at once, congested areas accepted fresh starts, medium
//    pairs waited until land time to merge, and landing order ignored which PR resolved the most remaining conflicts.
// C: all required facts already sit in OverlapMap ⊕ kit/feature-map (featureContext) ⊕ the case/land ledgers, and every
//    threshold belongs in src/kit/feature-overlap/policy.yaml (`ops:`).
// A: four deterministic operational levers driven by overlap weight (notifications are log-only, zero mail):
//    ① assign (assessClaimOverlap) — overlap weight >= bundle_weight_min: same hand → bundle · another hand → predecessor gate.
//    ② hot-area WIP limit (hotAreaWip · hotAreaPullFactor) — active features per module area >= cap → lower pull score
//       ("finish before starting").
//    ③ early integration (earlyIntegrationPlan) — medium-to-strong overlapping PR pairs trigger immediate smart-merge refresh
//       on the trailing PR whenever a new head is pushed.
//    ④ topological landing order (topologicalLandOrder) — greedily peel queued PRs by maximum remaining overlap weight
//       reduction (respecting strong serialize precedence), shrinking remaining conflicts fastest.
//    KPI (semanticConflictCardKpi) — count semantic conflict cards (open/recent clash:* cases + smart-merge semantic-conflict).
//
// 세 얼굴: 관측 = ClaimOverlapDecision · EarlyIntegrationTrigger · TopoLandResult · SemanticConflictCardKpi (log/ledger only) /
//          판단 근거 = policy.yaml `ops:` ⊕ OverlapMap weights ⊕ featureContext (structured fields, 0 LLM) /
//          수복과 인계 = work-next (bundle / predecessor skip / pull score demotion) · land-graph (early refresh · topo order).
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { FeatureContext } from '../feature-map/index.js';
import {
  landingOrder,
  OVERLAP_POLICY_PATH,
  STAGES,
  type EdgeKind,
  type FeatureNode,
  type Level,
  type OverlapMap,
  type OverlapPolicy,
  type Stage,
} from './index.js';
import { cellConcepts, predictedPaths } from './live.js';

export interface OverlapOpsPolicy {
  /** Minimum overlap edge weight to trigger assignment bundling (same hand) or predecessor gating (other hand). */
  readonly bundleWeightMin: number;
  /** Maximum active in-progress features in one module area before pull score is penalized. */
  readonly hotAreaWipLimit: number;
  /** Multiplicative pull score factor (< 1) applied when a candidate touches an over-WIP hot area. */
  readonly hotAreaScoreFactor: number;
  /** Path segment depth used to group files into module areas (e.g., 2 -> `src/kit`). */
  readonly hotAreaDepth: number;
  /** Minimum overlap edge weight (medium-to-strong) to trigger early smart-merge refresh on push. */
  readonly earlyMergeWeightMin: number;
  /** Minimum overlap edge weight included in the topological landing graph. */
  readonly topoMinWeight: number;
  /** Rolling window (minutes) for counting semantic conflict cards KPI. */
  readonly semanticCardKpiWindowMin: number;
}

export function parseOverlapOpsPolicy(text: string): OverlapOpsPolicy {
  const y = parse(text) as Record<string, unknown> | null;
  if (!y || y.schema !== 'feature-overlap-policy/1') {
    throw new Error('feature-overlap policy: schema must be feature-overlap-policy/1');
  }
  const ops = y.ops as Record<string, unknown> | undefined;
  if (!ops || typeof ops !== 'object' || Array.isArray(ops)) {
    throw new Error('feature-overlap policy: ops mapping is required');
  }
  const pos = (v: unknown, k: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw new Error(`feature-overlap policy: ops.${k} must be a positive number`);
    }
    return v;
  };
  const intPos = (v: unknown, k: string): number => {
    const n = pos(v, k);
    if (!Number.isInteger(n)) throw new Error(`feature-overlap policy: ops.${k} must be an integer`);
    return n;
  };
  const hotAreaScoreFactor = pos(ops.hot_area_score_factor, 'hot_area_score_factor');
  if (hotAreaScoreFactor >= 1) {
    throw new Error('feature-overlap policy: ops.hot_area_score_factor must be strictly < 1');
  }
  return {
    bundleWeightMin: pos(ops.bundle_weight_min, 'bundle_weight_min'),
    hotAreaWipLimit: intPos(ops.hot_area_wip_limit, 'hot_area_wip_limit'),
    hotAreaScoreFactor,
    hotAreaDepth: intPos(ops.hot_area_depth, 'hot_area_depth'),
    earlyMergeWeightMin: pos(ops.early_merge_weight_min, 'early_merge_weight_min'),
    topoMinWeight: pos(ops.topo_min_weight, 'topo_min_weight'),
    semanticCardKpiWindowMin: pos(ops.semantic_card_kpi_window_min, 'semantic_card_kpi_window_min'),
  };
}

export function loadOverlapOpsPolicy(path = OVERLAP_POLICY_PATH): OverlapOpsPolicy {
  return parseOverlapOpsPolicy(readFileSync(path, 'utf8'));
}

// ── ② Hot-area WIP limit ────────────────────────────────────────────────────────────────────────────────────────────

const isDocFile = (p: string): boolean => /\.md$/iu.test(p) || p.startsWith('docs/');

/** Normalize a repository file path into its module area key (e.g., `src/kit/a.ts` with depth 2 -> `src/kit`). */
export function areaKeyOf(file: string, depth: number): string | null {
  const clean = file.replace(/^\.?\//u, '').trim();
  if (!clean || isDocFile(clean)) return null;
  const parts = clean.split('/').filter(Boolean);
  if (!parts.length) return null;
  const dirParts = parts.length > 1 ? parts.slice(0, -1) : parts;
  return dirParts.slice(0, Math.max(1, depth)).join('/');
}

export interface HotAreaStatus {
  readonly area: string;
  readonly activeCount: number;
  readonly limit: number;
  readonly overLimit: boolean;
  readonly activeNodes: readonly string[];
}

/** Count active in-progress feature nodes per module area from the overlap map. */
export function hotAreaWip(map: Pick<OverlapMap, 'nodes'>, ops: OverlapOpsPolicy): Map<string, HotAreaStatus> {
  const byArea = new Map<string, Set<string>>();
  for (const n of map.nodes) {
    if (n.ended) continue;
    const nodeAreas = new Set<string>();
    for (const f of n.files) {
      const a = areaKeyOf(f, ops.hotAreaDepth);
      if (a) nodeAreas.add(a);
    }
    for (const a of nodeAreas) {
      let set = byArea.get(a);
      if (!set) {
        set = new Set<string>();
        byArea.set(a, set);
      }
      set.add(n.id);
    }
  }
  const out = new Map<string, HotAreaStatus>();
  for (const [area, ids] of byArea) {
    const activeNodes = [...ids].sort();
    out.set(area, {
      area,
      activeCount: activeNodes.length,
      limit: ops.hotAreaWipLimit,
      overLimit: activeNodes.length >= ops.hotAreaWipLimit,
      activeNodes,
    });
  }
  return out;
}

/** One count per overlap map and policy: a pull asks for every candidate cell over the same map. */
const wipOfMap = new WeakMap<object, WeakMap<object, Map<string, HotAreaStatus>>>();
function sharedHotAreaWip(map: Pick<OverlapMap, 'nodes'>, ops: OverlapOpsPolicy): Map<string, HotAreaStatus> {
  let byOps = wipOfMap.get(map.nodes);
  if (!byOps) { byOps = new WeakMap(); wipOfMap.set(map.nodes, byOps); }
  let wip = byOps.get(ops);
  if (!wip) { wip = hotAreaWip(map, ops); byOps.set(ops, wip); }
  return wip;
}

/** Evaluate hot-area WIP pressure for a candidate cell's files. Returns the most congested area if any. */
export function assessHotArea(files: readonly string[], map: Pick<OverlapMap, 'nodes'>, ops: OverlapOpsPolicy): {
  readonly hotArea: HotAreaStatus | null;
  readonly pullScoreFactor: number;
} {
  const wip = sharedHotAreaWip(map, ops);
  const areas = [...new Set(files.map((f) => areaKeyOf(f, ops.hotAreaDepth)).filter((a): a is string => !!a))].sort();
  let worst: HotAreaStatus | null = null;
  for (const area of areas) {
    const st = wip.get(area);
    if (!st) continue;
    if (!worst || st.activeCount > worst.activeCount || (st.activeCount === worst.activeCount && st.area < worst.area)) {
      worst = st;
    }
  }
  if (!worst || !worst.overLimit) return { hotArea: worst, pullScoreFactor: 1 };
  return { hotArea: worst, pullScoreFactor: ops.hotAreaScoreFactor };
}

// ── ① Claim-time assignment bundling / predecessor gating ───────────────────────────────────────────────────────────

export interface CandidateCellInput {
  readonly id: string;
  readonly title: string;
  readonly doneCriterion?: string | null;
  readonly body?: string | null;
  readonly refs?: readonly string[];
  /** Optional explicit predicted files (defaults to predictedPaths over cell text). */
  readonly files?: readonly string[];
  /** Optional explicit concepts (defaults to cellConcepts over cell id/text/refs). */
  readonly concepts?: readonly string[];
}

export interface ClaimOverlapMatch {
  readonly peerId: string;
  readonly peerCell: string | null;
  readonly peerPr: number | null;
  readonly peerSeat: string | null;
  readonly peerStage: Stage;
  readonly kind: EdgeKind;
  readonly weight: number;
  readonly files: readonly string[];
  readonly concepts: readonly string[];
  readonly basis: string;
  readonly featureContextBlock: string | null;
}

export interface ClaimOverlapDecision {
  /** allow = proceed normally · bundle = same seat already works an overlapping peer · predecessor = another seat owns an overlapping peer */
  readonly decision: 'allow' | 'bundle' | 'predecessor';
  readonly cell: string;
  readonly seat: string;
  /** Strongest overlapping peer above bundle_weight_min (null when decision = allow). */
  readonly match: ClaimOverlapMatch | null;
  /** All overlapping peers above bundle_weight_min, strongest first. */
  readonly matches: readonly ClaimOverlapMatch[];
  /** ② Hot-area WIP limit assessment for this candidate cell. */
  readonly hotArea: HotAreaStatus | null;
  /** Multiplicative pull score factor (< 1 when hotArea.overLimit). */
  readonly pullScoreFactor: number;
  /** Structured one-line audit summary (log-only; no notification mail). */
  readonly line: string;
}

/** What a peer names of the candidate's own set. The set is the candidate's, made once: a set per peer was a third of the time of a pull. */
const sharedSorted = (own: ReadonlySet<string>, peer: readonly string[] | undefined): string[] => {
  if (!own.size || !peer?.length) return [];
  const both = peer.filter((v) => own.has(v));
  return both.length ? [...new Set(both)].sort() : both;
};

const normSeat = (s: string | null | undefined): string | null => {
  const v = (s ?? '').split('/')[0]!.trim().toUpperCase();
  return v || null;
};

/**
 * Assess a candidate cell at claim time against the live in-progress OverlapMap (reusing kit/feature-map featureContext
 * when an overlapping peer is an open PR):
 *   - weight >= ops.bundleWeightMin & same seat owns/writes the peer -> `bundle` (same hand takes both)
 *   - weight >= ops.bundleWeightMin & another seat owns/writes the peer -> `predecessor` (gate behind peer)
 *   - hot area active features >= ops.hotAreaWipLimit -> `pullScoreFactor = ops.hotAreaScoreFactor` (< 1)
 */
export function assessClaimOverlap(input: {
  readonly cell: CandidateCellInput;
  readonly seat: string;
  readonly map: OverlapMap;
  readonly policy: OverlapPolicy;
  readonly ops: OverlapOpsPolicy;
  /** Optional reuse of kit/feature-map featureContext(pr) for PR peers. */
  readonly featureContextOf?: (pr: number) => FeatureContext | null;
}): ClaimOverlapDecision {
  const seat = normSeat(input.seat) ?? input.seat.trim().toUpperCase();
  const text = [input.cell.title, input.cell.body ?? '', input.cell.doneCriterion ?? '', (input.cell.refs ?? []).join(' ')].join('\n');
  const files = [...new Set(input.cell.files ?? predictedPaths(text))].sort();
  const concepts = [...new Set(input.cell.concepts ?? cellConcepts(input.cell.id, text, input.cell.refs ?? []))].sort();
  const candStageWeight = input.policy.stageWeight.claimed;

  const ownFiles = new Set(files), ownConcepts = new Set(concepts);
  const matches: ClaimOverlapMatch[] = [];
  for (const peer of input.map.nodes) {
    if (peer.ended) continue;
    if (peer.cell && peer.cell === input.cell.id) continue;
    const peerFiles = sharedSorted(ownFiles, peer.files);
    const peerConcepts = sharedSorted(ownConcepts, peer.concepts);
    const kind: EdgeKind | null = peerFiles.length ? 'file' : peerConcepts.length ? 'concept' : null;
    if (!kind) continue;
    // Candidate liveness is 1.0 (just claiming now); peer uses its live liveness weight.
    const weight = candStageWeight * input.policy.stageWeight[peer.stage] * input.policy.kindWeight[kind] * peer.live.weight;
    if (weight < input.ops.bundleWeightMin) continue;
    let ctxBlock: string | null = null;
    if (peer.pr !== undefined && input.featureContextOf) {
      try {
        const fc = input.featureContextOf(peer.pr);
        ctxBlock = fc?.block?.trim() ? fc.block : null;
      } catch {
        ctxBlock = null;
      }
    }
    const peerSeat = normSeat(peer.writer ?? peer.seat);
    const basis = [
      peerFiles.length ? `files ${peerFiles.slice(0, 3).join(',')}${peerFiles.length > 3 ? ` +${peerFiles.length - 3}` : ''}` : '',
      peerConcepts.length ? `concepts ${peerConcepts.slice(0, 3).join(',')}` : '',
    ].filter(Boolean).join(' · ');
    matches.push({
      peerId: peer.id,
      peerCell: peer.cell ?? null,
      peerPr: peer.pr ?? null,
      peerSeat,
      peerStage: peer.stage,
      kind,
      weight,
      files: peerFiles,
      concepts: peerConcepts,
      basis,
      featureContextBlock: ctxBlock,
    });
  }
  matches.sort((a, b) => b.weight - a.weight || (a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0));

  const { hotArea, pullScoreFactor } = assessHotArea(files, input.map, input.ops);
  const top = matches[0] ?? null;
  if (!top) {
    const hotNote = hotArea?.overLimit ? ` · hot-area ${hotArea.area} (${hotArea.activeCount}/${hotArea.limit}) pull×${pullScoreFactor}` : '';
    return { decision: 'allow', cell: input.cell.id, seat, match: null, matches: [], hotArea, pullScoreFactor, line: `allow ${input.cell.id}${hotNote}` };
  }

  // If ANY overlapping peer above threshold is held by a DIFFERENT seat, gate as predecessor so two hands never collide.
  const otherPeer = matches.find((m) => m.peerSeat !== null && m.peerSeat !== seat);
  if (otherPeer) {
    const peerLabel = otherPeer.peerPr ? `#${otherPeer.peerPr}` : otherPeer.peerCell ?? otherPeer.peerId;
    return {
      decision: 'predecessor',
      cell: input.cell.id,
      seat,
      match: otherPeer,
      matches,
      hotArea,
      pullScoreFactor,
      line: `predecessor ${input.cell.id} after ${peerLabel} (${otherPeer.peerSeat} · w=${otherPeer.weight.toFixed(3)} · ${otherPeer.basis})`,
    };
  }

  // If the same seat already owns/writes the overlapping peer, bundle this cell onto the same hand.
  const ownPeer = matches.find((m) => m.peerSeat === seat);
  if (ownPeer) {
    const peerLabel = ownPeer.peerPr ? `#${ownPeer.peerPr}` : ownPeer.peerCell ?? ownPeer.peerId;
    return {
      decision: 'bundle',
      cell: input.cell.id,
      seat,
      match: ownPeer,
      matches,
      hotArea,
      // Bundling onto the same hand finishes the existing feature cluster rather than adding a new hand to the hot area.
      pullScoreFactor: 1,
      line: `bundle ${input.cell.id} with ${peerLabel} (${seat} · w=${ownPeer.weight.toFixed(3)} · ${ownPeer.basis})`,
    };
  }

  // Overlapping peer exists with unknown seat (e.g., external PR) -> gate as predecessor (fail-safe against blind collision).
  const fallbackLabel = top.peerPr ? `#${top.peerPr}` : top.peerCell ?? top.peerId;
  return {
    decision: 'predecessor',
    cell: input.cell.id,
    seat,
    match: top,
    matches,
    hotArea,
    pullScoreFactor,
    line: `predecessor ${input.cell.id} after ${fallbackLabel} (unassigned peer · w=${top.weight.toFixed(3)} · ${top.basis})`,
  };
}

// ── ④ Overlap-graph topological landing order ───────────────────────────────────────────────────────────────────────

export interface TopoPrLike {
  readonly number: number;
}

export interface TopoReductionStep {
  readonly pr: number;
  readonly resolvedWeight: number;
  readonly remainingWeight: number;
}

export interface TopoLandResult<T extends TopoPrLike> {
  readonly order: T[];
  readonly reductions: readonly TopoReductionStep[];
  readonly totalOverlapWeight: number;
}

const stageRankOf = (s: Stage | undefined): number => (s ? STAGES.indexOf(s) : -1);

/**
 * Order queued PRs by overlap-graph topological peeling:
 *   - Directed precedence from strong serialize edges (`edge.order = [first, second]`) is respected first.
 *   - Among currently unblocked PRs, pick the one whose landing reduces the MOST remaining overlap weight
 *     (sum of incident edge weights >= ops.topoMinWeight to still-unlanded PRs), tie-breaking by stage progress,
 *     then original queue order, then PR number.
 */
export function topologicalLandOrder<T extends TopoPrLike>(
  prs: readonly T[],
  map: Pick<OverlapMap, 'nodes' | 'edges'>,
  ops: OverlapOpsPolicy,
): TopoLandResult<T> {
  if (prs.length <= 1) {
    return {
      order: [...prs],
      reductions: prs.map((p) => ({ pr: p.number, resolvedWeight: 0, remainingWeight: 0 })),
      totalOverlapWeight: 0,
    };
  }
  const byNo = new Map<number, T>();
  const baseIdx = new Map<number, number>();
  prs.forEach((p, idx) => {
    if (!byNo.has(p.number)) {
      byNo.set(p.number, p);
      baseIdx.set(p.number, idx);
    }
  });
  const prOfNode = new Map<string, { pr: number; stage: Stage }>();
  for (const n of map.nodes) {
    if (n.pr !== undefined && byNo.has(n.pr)) prOfNode.set(n.id, { pr: n.pr, stage: n.stage });
  }
  const stageByPr = new Map<number, Stage>();
  for (const { pr, stage } of prOfNode.values()) stageByPr.set(pr, stage);

  // Build weighted undirected overlap edges + directed precedence (strong serialize order) among queued PRs.
  const adj = new Map<number, Map<number, number>>();
  const preds = new Map<number, Set<number>>();
  const succs = new Map<number, Set<number>>();
  for (const n of byNo.keys()) {
    adj.set(n, new Map());
    preds.set(n, new Set());
    succs.set(n, new Set());
  }
  let totalWeight = 0;
  for (const e of map.edges) {
    if (e.weight < ops.topoMinWeight) continue;
    const na = prOfNode.get(e.a);
    const nb = prOfNode.get(e.b);
    if (!na || !nb || na.pr === nb.pr) continue;
    const prevW = adj.get(na.pr)!.get(nb.pr) ?? 0;
    const w = Math.max(prevW, e.weight);
    if (w > prevW) {
      totalWeight += w - prevW;
      adj.get(na.pr)!.set(nb.pr, w);
      adj.get(nb.pr)!.set(na.pr, w);
    }
    if (e.order && e.order.length >= 2) {
      const [first, second] = e.order;
      if (first !== undefined && second !== undefined && first !== second && byNo.has(first) && byNo.has(second)) {
        // Avoid trivial 2-cycles if conflicting edges exist.
        if (!preds.get(first)!.has(second)) {
          preds.get(second)!.add(first);
          succs.get(first)!.add(second);
        }
      }
    }
  }

  const remaining = new Set<number>(byNo.keys());
  let remainingWeight = totalWeight;
  const order: T[] = [];
  const reductions: TopoReductionStep[] = [];

  const incidentWeight = (pr: number): number => {
    let sum = 0;
    for (const [other, w] of adj.get(pr)!) if (remaining.has(other)) sum += w;
    return sum;
  };

  while (remaining.size > 0) {
    const remList = [...remaining];
    let ready = remList.filter((n) => {
      for (const p of preds.get(n)!) if (remaining.has(p)) return false;
      return true;
    });
    if (!ready.length) {
      // Break any cycle cleanly by picking lowest unsatisfied in-degree.
      let minDeg = Number.POSITIVE_INFINITY;
      for (const n of remList) {
        let deg = 0;
        for (const p of preds.get(n)!) if (remaining.has(p)) deg++;
        if (deg < minDeg) { minDeg = deg; ready = [n]; }
        else if (deg === minDeg) ready.push(n);
      }
    }
    ready.sort((a, b) => {
      const wa = incidentWeight(a);
      const wb = incidentWeight(b);
      if (Math.abs(wb - wa) > 1e-9) return wb - wa;
      const sa = stageRankOf(stageByPr.get(a));
      const sb = stageRankOf(stageByPr.get(b));
      if (sb !== sa) return sb - sa;
      return (baseIdx.get(a)! - baseIdx.get(b)!) || (a - b);
    });
    const pick = ready[0]!;
    const resolved = incidentWeight(pick);
    remaining.delete(pick);
    remainingWeight = Math.max(0, remainingWeight - resolved);
    order.push(byNo.get(pick)!);
    reductions.push({
      pr: pick,
      resolvedWeight: Number(resolved.toFixed(4)),
      remainingWeight: Number(remainingWeight.toFixed(4)),
    });
  }

  return { order, reductions, totalOverlapWeight: Number(totalWeight.toFixed(4)) };
}

// ── ③ Early integration on push for medium-to-strong pairs ──────────────────────────────────────────────────────────

export interface EarlyIntegrationTrigger {
  readonly trailingPr: number;
  readonly trailingHead: string;
  readonly leadPr: number;
  readonly leadHead: string;
  readonly pairKey: string;
  readonly weight: number;
  readonly level: Level;
  readonly kind: EdgeKind;
  readonly files: readonly string[];
  readonly concepts: readonly string[];
  readonly basis: string;
  readonly reason: string;
}

/**
 * Plan immediate smart-merge refreshes for medium-to-strong overlapping PR pairs whenever the trailing PR (or lead PR)
 * has a new head not yet early-integrated against its lead.
 * `syncedKeyByPr` maps `trailingPr -> "<trailingHead>@<leadHead>"` (already early-integrated on this exact pair of heads).
 * Zero notification mail — returns structured refresh triggers for the land-graph finisher.
 */
export function earlyIntegrationPlan(
  map: Pick<OverlapMap, 'nodes' | 'edges'>,
  ops: OverlapOpsPolicy,
  syncedKeyByPr: ReadonlyMap<number, string> = new Map(),
): EarlyIntegrationTrigger[] {
  const nodeById = new Map<string, FeatureNode>(map.nodes.map((n) => [n.id, n]));
  const prNodes = map.nodes.filter((n): n is (typeof n) & { pr: number; head: string } => n.pr !== undefined && !!n.head && !n.ended);
  const topo = topologicalLandOrder(prNodes.map((n) => ({ number: n.pr })), map, ops);
  const rankByPr = new Map<number, number>(topo.order.map((p, idx) => [p.number, idx]));

  // One strongest lead trigger per trailing PR per push so we never enqueue duplicate refreshes in one tick.
  const bestByTrailing = new Map<number, EarlyIntegrationTrigger>();
  for (const e of map.edges) {
    if (e.weight < ops.earlyMergeWeightMin) continue;
    const na = nodeById.get(e.a);
    const nb = nodeById.get(e.b);
    if (!na || !nb || na.pr === undefined || nb.pr === undefined || !na.head || !nb.head) continue;
    if (na.ended || nb.ended) continue;
    const [leadNo, trailNo] = e.order && e.order.length >= 2
      ? [e.order[0]!, e.order[1]!]
      : (rankByPr.get(na.pr) ?? Number.MAX_SAFE_INTEGER) <= (rankByPr.get(nb.pr) ?? Number.MAX_SAFE_INTEGER)
        ? [na.pr, nb.pr]
        : landingOrder(na, nb);
    const lead = leadNo === na.pr ? na : nb;
    const trailing = trailNo === na.pr ? na : nb;
    const syncKey = `${trailing.head}@${lead.head}`;
    if (syncedKeyByPr.get(trailing.pr!) === syncKey) continue;
    const prev = bestByTrailing.get(trailing.pr!);
    if (prev && prev.weight >= e.weight) continue;
    bestByTrailing.set(trailing.pr!, {
      trailingPr: trailing.pr!,
      trailingHead: trailing.head!,
      leadPr: lead.pr!,
      leadHead: lead.head!,
      pairKey: syncKey,
      weight: e.weight,
      level: e.level,
      kind: e.kind,
      files: e.files,
      concepts: e.concepts,
      basis: e.basis,
      reason: `early-integrate #${trailing.pr} against #${lead.pr} (${e.level} w=${e.weight.toFixed(3)} · ${e.basis})`,
    });
  }
  return [...bestByTrailing.values()].sort((a, b) => b.weight - a.weight || a.trailingPr - b.trailingPr);
}

// ── ⑤ Semantic conflict card count KPI ──────────────────────────────────────────────────────────────────────────────

export interface SemanticConflictCardKpi {
  /** Total semantic conflict cards (open/recent clash cards + recent smart-merge semantic-conflict cards). */
  readonly count: number;
  readonly openClashCards: number;
  readonly recentSemanticConflicts: number;
  readonly windowMin: number;
  readonly ids: readonly string[];
  readonly line: string;
}

export function semanticConflictCardKpi(input: {
  readonly cases: ReadonlyArray<{ readonly id: string; readonly state: string; readonly openedAt?: string; readonly updatedAt?: string }>;
  readonly landRows?: ReadonlyArray<{ readonly at: string; readonly pr: number; readonly head?: string; readonly event: string; readonly result?: string }>;
  readonly nowMs: number;
  readonly ops: OverlapOpsPolicy;
}): SemanticConflictCardKpi {
  const windowMs = input.ops.semanticCardKpiWindowMin * 60_000;
  const inWindow = (iso: string | undefined): boolean => {
    if (!iso) return false;
    const t = Date.parse(iso);
    return Number.isFinite(t) && input.nowMs - t <= windowMs && t <= input.nowMs + 60_000;
  };
  const clashIds = new Set<string>();
  for (const c of input.cases) {
    if (!c.id.startsWith('clash:')) continue;
    if (c.state !== 'resolved' || inWindow(c.updatedAt ?? c.openedAt)) clashIds.add(c.id);
  }
  const semanticMergeIds = new Set<string>();
  for (const r of input.landRows ?? []) {
    if (r.event !== 'smart-merge' || r.result !== 'semantic-conflict') continue;
    if (inWindow(r.at)) semanticMergeIds.add(`semantic-merge:#${r.pr}:${(r.head ?? '').slice(0, 12)}`);
  }
  const ids = [...clashIds, ...semanticMergeIds].sort();
  const count = ids.length;
  return {
    count,
    openClashCards: clashIds.size,
    recentSemanticConflicts: semanticMergeIds.size,
    windowMin: input.ops.semanticCardKpiWindowMin,
    ids,
    line: `semantic_conflict_cards ${count} (clash ${clashIds.size} · smart-merge ${semanticMergeIds.size} · ${input.ops.semanticCardKpiWindowMin}m)`,
  };
}
