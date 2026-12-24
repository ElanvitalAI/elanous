// kit/feature-overlap — FEATURE-OVERLAP-MAP (대표 11-29 22:1x «미리 파일 겹침이 감지 가능하지 않나 · 초기 단계부터 착지 단계로 올수록
// 진해지는 개념 · 맵을 어떤 식으로 만들면 좋을까» · 22:2x «맵만 계속 칠해져 있으면 지금 draft PR 과 같은 사태»).
//
// S: two features that touch the same files met for the first time at land time — as a merge-conflict refusal, after both
//    hands had finished. The facts that predict it existed much earlier: the cell names its paths at claim, the hand's
//    worktree diff shows them while it works, the PR lists them, a ready head has its changed symbols, and git merge-tree
//    tells whether two queued heads really conflict.
// C: nobody joined them into one picture, and nothing faded a feature whose hand had left (an abandoned claim stays painted).
// Q: what map, computed from the existing ledgers only, gets darker as features move toward landing — and acts on itself?
// A: nodes = in-progress features (a claimed cell · a hand's worktree · an open PR · a ready head · a queued head), each with
//    the file set of the strongest evidence it has reached; edges = what two nodes share (concept < file < symbol < real
//    conflict) weighted by both stages × the kind × both nodes' liveness (kit/pin-liveness). Levels and actions come from
//    policy.yaml; every action has one owner (DSP · train manager). Nothing is stored: the map is recomputed from
//    the ledgers on every call (`buildOverlapMap` is pure · src/kit/feature-overlap/live.ts reads the ledgers and git).
//
// 세 얼굴: 관측 = `eln land overlap` (pair · stages · weight · basis · next action) ⊕ the fed snapshot line «강한 겹침 N 쌍» ⊕ the
//          feature-overlap case ledger (strong pairs · clash cards · abandon hand-offs) / 판단 근거 = policy.yaml (stage · kind weights ·
//          level bounds) ⊕ kit/pin-liveness (evidence → weight) — structured facts only (paths · symbols · merge-tree exit) /
//          수복과 인계 = the train manager acts on the map in the same tick (src/kit/feature-overlap/act.ts · no shadow stage):
//          serialize (runtime lane pin) · clash card · abandon → the node's own door · medium pairs are recorded only (no mail).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { judgePin, type LivenessPolicy, type PinSpec, type PinVerdict, type Evidence } from '../pin-liveness/index.js';

export const STAGES = ['claimed', 'wip', 'pr-opened', 'ready', 'landing-queue'] as const;
export type Stage = typeof STAGES[number];
export const EDGE_KINDS = ['concept', 'file', 'symbol', 'conflict'] as const;
export type EdgeKind = typeof EDGE_KINDS[number];
export type Level = 'weak' | 'medium' | 'strong';

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface OverlapPolicy {
  readonly stageWeight: Readonly<Record<Stage, number>>;
  readonly kindWeight: Readonly<Record<EdgeKind, number>>;
  readonly levelMin: Readonly<Record<Level, number>>;
  readonly noticeSeverity: string; readonly clashSeverity: string; readonly noticeClockMin: number;
  readonly strongFilePrs?: number;
  readonly maxNodes: number; readonly mergeTreePairsMax: number; readonly symbolHeadsMax: number; readonly fetchHeadsMax: number; readonly gitTimeoutMs: number;
  /** FED-SNAPSHOT-SINGLE-FLIGHT — one live map per process ⊕ state root is shared this long (0 / absent = no sharing). */
  readonly shareTtlMs?: number;
  /** Maximum elapsed time for the detached overlap calculation. */
  readonly workerTimeoutMs?: number;
  /** HOT-FILE-SPLIT-FROM-OVERLAP (hot-split.ts) — when a file hot day after day becomes a split refactor cell */
  readonly hotFileSplit: HotFileSplitPolicy;
}
export interface HotFileSplitPolicy {
  readonly windowDays: number; readonly levels: readonly Level[]; readonly minWeightSum: number; readonly minDays: number; readonly minPairs: number;
  readonly owner: string; readonly priority: 'P0' | 'P1' | 'P2'; readonly maxCellsPerTick: number; readonly maxPairs?: number; readonly foldBytes?: number;
}
export const OVERLAP_POLICY_PATH = join(import.meta.dir, 'policy.yaml');

export function parseOverlapPolicy(text: string): OverlapPolicy {
  const y = parse(text) as Record<string, unknown> | null;
  if (!y || y.schema !== 'feature-overlap-policy/1') throw new Error('feature-overlap policy: schema must be feature-overlap-policy/1');
  const pos = (v: unknown, k: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`feature-overlap policy: ${k} must be a positive number`); return v; };
  const table = <K extends string>(v: unknown, keys: readonly K[], k: string): Record<K, number> => {
    const m = (v ?? {}) as Record<string, unknown>;
    return Object.fromEntries(keys.map(x => [x, pos(m[x], `${k}.${x}`)])) as Record<K, number>;
  };
  const word = (v: unknown, k: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`feature-overlap policy: ${k} required`); return v.trim(); };
  return {
    stageWeight: table(y.stage_weight, STAGES, 'stage_weight'),
    kindWeight: table(y.kind_weight, EDGE_KINDS, 'kind_weight'),
    levelMin: table(y.level_min, ['weak', 'medium', 'strong'] as const, 'level_min'),
    noticeSeverity: word(y.notice_severity, 'notice_severity'), clashSeverity: word(y.clash_severity, 'clash_severity'), noticeClockMin: pos(y.notice_clock_min, 'notice_clock_min'),
    ...(y.strong_file_prs === undefined ? {} : { strongFilePrs: Math.max(2, Math.floor(pos(y.strong_file_prs, 'strong_file_prs'))) }),
    maxNodes: pos(y.max_nodes, 'max_nodes'), mergeTreePairsMax: pos(y.merge_tree_pairs_max, 'merge_tree_pairs_max'), symbolHeadsMax: pos(y.symbol_heads_max, 'symbol_heads_max'),
    fetchHeadsMax: pos(y.fetch_heads_max, 'fetch_heads_max'), gitTimeoutMs: pos(y.git_timeout_ms, 'git_timeout_ms'),
    ...(typeof y.share_ttl_ms === 'number' && Number.isFinite(y.share_ttl_ms) && y.share_ttl_ms > 0 ? { shareTtlMs: y.share_ttl_ms } : {}),
    ...(y.worker_timeout_ms === undefined ? {} : { workerTimeoutMs: pos(y.worker_timeout_ms, 'worker_timeout_ms') }),
    hotFileSplit: parseHotFileSplit(y.hot_file_split, pos, word),
  };
}
function parseHotFileSplit(v: unknown, pos: (v: unknown, k: string) => number, word: (v: unknown, k: string) => string): HotFileSplitPolicy {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('feature-overlap policy: hot_file_split required');
  const h = v as Record<string, unknown>;
  const k = (x: string) => `hot_file_split.${x}`;
  const int = (x: unknown, key: string): number => { const n = pos(x, key); if (!Number.isInteger(n)) throw new Error(`feature-overlap policy: ${key} must be a whole number`); return n; };
  const levels = h.levels;
  if (!Array.isArray(levels) || !levels.length || levels.some(l => l !== 'medium' && l !== 'strong')) throw new Error(`feature-overlap policy: ${k('levels')} must list medium and/or strong`);
  const priority = word(h.priority, k('priority'));
  if (priority !== 'P0' && priority !== 'P1' && priority !== 'P2') throw new Error(`feature-overlap policy: ${k('priority')} must be P0|P1|P2`);
  return {
    windowDays: int(h.window_days, k('window_days')), levels: [...new Set(levels as Level[])], minWeightSum: pos(h.min_weight_sum, k('min_weight_sum')),
    minDays: int(h.min_days, k('min_days')), minPairs: int(h.min_pairs, k('min_pairs')), owner: word(h.owner, k('owner')), priority,
    maxCellsPerTick: int(h.max_cells_per_tick, k('max_cells_per_tick')),
    ...(h.max_pairs === undefined ? {} : { maxPairs: int(h.max_pairs, k('max_pairs')) }),
    ...(h.fold_bytes === undefined ? {} : { foldBytes: int(h.fold_bytes, k('fold_bytes')) }),
  };
}
export function loadOverlapPolicy(path = OVERLAP_POLICY_PATH): OverlapPolicy { return parseOverlapPolicy(readFileSync(path, 'utf8')); }

// ── nodes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One in-progress feature. `files` = the file set of the strongest evidence this node has reached (a prediction at claim is
 *  replaced by the real diff as soon as the hand has one — a predicted overlap that the real diff does not share disappears). */
export interface FeatureNode {
  /** `pr:<n>` for a node with a PR · `cell:<id>` for a claimed / wip cell without one. */
  readonly id: string;
  readonly stage: Stage;
  readonly pr?: number; readonly head?: string; readonly branch?: string;
  readonly cell?: string | null; readonly seat?: string | null; readonly author?: string | null; readonly draft?: boolean;
  /** the writer seat (a PR: body «작성:» → branch rule · kit/work-pull/seat-wip prWriterSeat · a cell: the claiming hand) */
  readonly writer?: string | null;
  readonly files: readonly string[];
  /** `path#name` of the changed functions / exports (ready ⊕ landing-queue). */
  readonly symbols?: readonly string[];
  /** `cell:<id>` · `doc:<path>` · `decision:D-nn` */
  readonly concepts?: readonly string[];
  readonly doneWhen?: string | null;
  /** «still alive» evidence of this stage (kit/pin-liveness) — tab · diff change · commit / push · pregate run · cell lease. */
  readonly evidence: readonly Evidence[];
  /** an end ritual seen: tab closed · released · cell green · landed / closed → the node leaves the map at once */
  readonly ended?: string | null;
}

export const nodeSpec: PinSpec<FeatureNode> = {
  kind: (n) => `overlap.${n.stage}`,
  id: (n) => n.id,
  evidence: (n) => n.evidence,
  ended: (n) => n.ended ?? null,
};

/** Merge a cell-only node and a PR node naming the same cell: the PR (later stage) wins · the cell's concepts / done-when stay. */
export function mergeNodes(nodes: readonly FeatureNode[]): FeatureNode[] {
  const prCells = new Map<string, FeatureNode>();
  for (const n of nodes) if (n.pr !== undefined && n.cell) prCells.set(n.cell, n);
  const out: FeatureNode[] = [];
  for (const n of nodes) {
    if (n.pr === undefined && n.cell && prCells.has(n.cell)) continue;
    if (n.pr !== undefined && n.cell) {
      const c = nodes.find(x => x.pr === undefined && x.cell === n.cell);
      out.push(c ? { ...n, concepts: [...new Set([...(n.concepts ?? []), ...(c.concepts ?? [])])], doneWhen: n.doneWhen ?? c.doneWhen ?? null, seat: n.seat ?? c.seat ?? null,
        evidence: [...n.evidence, ...c.evidence] } : n);
      continue;
    }
    out.push(n);
  }
  return out;
}

// ── edges ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** record-only = a medium pair is on the map (eln land overlap · fed snapshot) and nothing is sent — 대표 11-29 22:3x «알림으로
 *  해결될 일 아님»: the structural moves (claim bundling · WIP limit per hot area · early smart merge · coupling refactor cells)
 *  come in the next PRs. */
export type NextAction = 'bundle-at-claim' | 'record-only' | 'serialize' | 'clash-card';
export const ACTION_OWNER: Readonly<Record<NextAction | 'abandon', 'dsp' | 'train-manager'>> = {
  'bundle-at-claim': 'dsp', 'record-only': 'train-manager', serialize: 'train-manager', 'clash-card': 'train-manager', abandon: 'train-manager',
};

export interface OverlapEdge {
  /** node ids, a < b */
  readonly a: string; readonly b: string;
  readonly kind: EdgeKind; readonly level: Level; readonly weight: number;
  readonly files: readonly string[]; readonly symbols: readonly string[]; readonly concepts: readonly string[];
  /** merge-tree conflicted paths (null = not computed for this pair) */
  readonly conflict: readonly string[] | null;
  /** two different cells cite the same doc / decision and share a changed symbol or a conflict */
  readonly clash: boolean;
  readonly next: NextAction;
  /** for serialize: the landing order (PR numbers · the further-along / older first) */
  readonly order?: readonly number[];
  readonly basis: string;
}

export interface OverlapMap {
  readonly at: string;
  readonly nodes: ReadonlyArray<FeatureNode & { readonly live: PinVerdict }>;
  readonly edges: readonly OverlapEdge[];
  /** Inactive work goes to triage. Confirmed open PRs still participate in file overlap. */
  readonly suspects: ReadonlyArray<{ readonly node: FeatureNode; readonly live: PinVerdict }>;
  /** nodes removed by an end ritual (tab closed · released · green · landed) */
  readonly ended: ReadonlyArray<{ readonly id: string; readonly basis: string }>;
}

const shared = (x: readonly string[] | undefined, y: readonly string[] | undefined): string[] => { const s = new Set(y ?? []); return [...new Set((x ?? []).filter(v => s.has(v)))].sort(); };
const pairKey = (a: string, b: string): string => `${a}|${b}`;
const decisions = (cs: readonly string[]): string[] => cs.filter(c => c.startsWith('doc:') || c.startsWith('decision:'));
const stageRank = (s: Stage): number => STAGES.indexOf(s);
const queued = (s: Stage): boolean => s === 'ready' || s === 'landing-queue';

/** The landing order of two PR nodes: the one further along first · then the older (lower) PR. */
export function landingOrder(x: FeatureNode, y: FeatureNode): number[] {
  const [first, second] = stageRank(x.stage) !== stageRank(y.stage) ? (stageRank(x.stage) > stageRank(y.stage) ? [x, y] : [y, x]) : ((x.pr ?? 0) <= (y.pr ?? 0) ? [x, y] : [y, x]);
  return [first.pr!, second.pr!];
}

/**
 * Build the map. Pure: `conflicts(a, b)` answers the merge-tree question for two queued PR nodes (null = not computed) — the
 * live reader runs git merge-tree, a sim world runs it on a synthetic repo.
 */
export function buildOverlapMap(input: readonly FeatureNode[], policy: OverlapPolicy, liveness: LivenessPolicy, nowMs: number,
  conflicts: (a: FeatureNode, b: FeatureNode) => readonly string[] | null = () => null): OverlapMap {
  // Bound speculative claims only. Confirmed inventory must never disappear behind the claim cap.
  let claims = 0;
  const nodes = mergeNodes(input).filter(n => n.pr !== undefined || n.stage === 'wip' || ++claims <= policy.maxNodes);
  const kept: Array<FeatureNode & { live: PinVerdict }> = []; const suspects: Array<{ node: FeatureNode; live: PinVerdict }> = []; const ended: Array<{ id: string; basis: string }> = [];
  for (const n of nodes) {
    // An open head proves file ownership, not recent author activity. Keep the idle triage signal independent.
    if (n.pr !== undefined && n.evidence.some(e => e.source === 'open-snapshot')) {
      const activity = judgePin({ ...n, evidence: n.evidence.filter(e => e.source !== 'open-snapshot') }, nodeSpec, liveness, nowMs);
      if (activity.state === 'suspect') suspects.push({ node: n, live: activity });
    }
    const live = judgePin(n, nodeSpec, liveness, nowMs);
    if (live.state === 'ended') ended.push({ id: n.id, basis: live.basis });
    else if (live.state === 'suspect') suspects.push({ node: n, live });
    else kept.push({ ...n, live });
  }
  kept.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const edges: OverlapEdge[] = [];
  const touches = new Map<string, number>();
  for (const n of kept) if (n.pr !== undefined) for (const f of new Set(n.files)) touches.set(f, (touches.get(f) ?? 0) + 1);
  let mergeTrees = 0;
  for (let i = 0; i < kept.length; i++) for (let j = i + 1; j < kept.length; j++) {
    const a = kept[i]!; const b = kept[j]!;
    if (a.cell && b.cell && a.cell === b.cell && a.pr === undefined && b.pr === undefined) continue;
    const files = shared(a.files, b.files);
    const symbols = shared(a.symbols, b.symbols);
    const concepts = shared(a.concepts, b.concepts);
    let conflict: readonly string[] | null = null;
    if (files.length && queued(a.stage) && queued(b.stage) && a.pr !== undefined && b.pr !== undefined && mergeTrees < policy.mergeTreePairsMax) {
      mergeTrees++;
      try { conflict = conflicts(a, b); } catch { conflict = null; }
    }
    const kind: EdgeKind | null = conflict && conflict.length ? 'conflict' : symbols.length ? 'symbol' : files.length ? 'file' : concepts.length ? 'concept' : null;
    if (!kind) continue;
    const weight = policy.stageWeight[a.stage] * policy.stageWeight[b.stage] * policy.kindWeight[kind] * a.live.weight * b.live.weight;
    const pressure = a.pr !== undefined && b.pr !== undefined && files.find(f => (touches.get(f) ?? 0) >= (policy.strongFilePrs ?? Infinity));
    const serialize = kind === 'conflict' && weight >= policy.levelMin.strong;
    const level: Level | null = serialize || pressure ? 'strong' : weight >= policy.levelMin.medium ? 'medium' : weight >= policy.levelMin.weak ? 'weak' : null;
    if (!level) continue;
    const clash = !!(a.cell && b.cell && a.cell !== b.cell && a.doneWhen && b.doneWhen && decisions(concepts).length && (symbols.length || (conflict?.length ?? 0) > 0));
    const next: NextAction = clash ? 'clash-card' : serialize ? 'serialize' : level !== 'weak' ? 'record-only' : 'bundle-at-claim';
    const order = serialize ? landingOrder(a, b) : undefined;
    const basis = [pressure ? `${touches.get(pressure)} open PRs on ${pressure}` : '', conflict?.length ? `merge-tree conflict ${conflict.slice(0, 3).join(',')}` : '', symbols.length ? `symbols ${symbols.slice(0, 3).join(',')}` : '',
      files.length ? `files ${files.slice(0, 3).join(',')}${files.length > 3 ? ` +${files.length - 3}` : ''}` : '', concepts.length ? `concepts ${concepts.slice(0, 3).join(',')}` : ''].filter(Boolean).join(' · ');
    edges.push({ a: a.id, b: b.id, kind, level, weight, files, symbols, concepts, conflict, clash, next, ...(order ? { order } : {}), basis });
  }
  edges.sort((x, y) => Number(y.level === 'strong') - Number(x.level === 'strong') || y.weight - x.weight || (pairKey(x.a, x.b) < pairKey(y.a, y.b) ? -1 : 1));
  return { at: new Date(nowMs).toISOString(), nodes: kept, edges, suspects, ended };
}

// ── readers (DSP · kit/feature-map · fed snapshot) ────────────────────────────────────────────────────────

/** The PR numbers that overlap `pr` (any level), strongest first — the seam kit/feature-map's `overlapPeers(pr)` reads. */
export function overlapPeersOf(map: OverlapMap, pr: number): number[] {
  const id = `pr:${pr}`;
  const prOf = (nid: string): number | null => { const n = map.nodes.find(x => x.id === nid); return n?.pr ?? null; };
  const out: number[] = [];
  for (const e of map.edges) {
    const other = e.a === id ? e.b : e.b === id ? e.a : null;
    const n = other ? prOf(other) : null;
    if (n !== null && !out.includes(n)) out.push(n);
  }
  return out;
}

/** The weak edges a claim of `cell` would join — FEATURE-OVERLAP-AT-CLAIM (DSP bundles or orders them · next PR). */
export function claimOverlaps(map: OverlapMap, cell: string): OverlapEdge[] {
  const ids = new Set(map.nodes.filter(n => n.cell === cell).map(n => n.id));
  return map.edges.filter(e => ids.has(e.a) || ids.has(e.b));
}

export function levelCounts(map: Pick<OverlapMap, 'edges'>): Record<Level, number> {
  return { weak: map.edges.filter(e => e.level === 'weak').length, medium: map.edges.filter(e => e.level === 'medium').length, strong: map.edges.filter(e => e.level === 'strong').length };
}

/** `eln land overlap` table rows. */
export function overlapTable(map: OverlapMap): string[] {
  const st = new Map(map.nodes.map(n => [n.id, n]));
  const label = (id: string): string => { const n = st.get(id); return n ? `${id}[${n.stage}${n.live.state === 'decaying' ? ` ↓${n.live.weight.toFixed(2)}` : n.live.state === 'unknown' ? ' ?' : ''}]` : id; };
  const c = levelCounts(map);
  return [
    `feature overlap · ${map.at} · nodes ${map.nodes.length} · edges strong ${c.strong} · medium ${c.medium} · weak ${c.weak} · abandon-suspect ${map.suspects.length} · ended ${map.ended.length}`,
    ...map.edges.map(e => `${e.level.padEnd(6)} ${e.weight.toFixed(3)}  ${label(e.a)} × ${label(e.b)}  ${e.kind} · ${e.basis} → ${e.next}${e.order ? ` ${e.order.map(n => `#${n}`).join('→')}` : ''} (${ACTION_OWNER[e.next]})`),
    ...map.suspects.map(s => `abandon ${s.node.id}[${s.node.stage}] idle ${Math.round(s.live.idleMin ?? 0)} min (${s.live.basis}) weight ${s.live.weight.toFixed(2)} → abandon (${ACTION_OWNER.abandon})`),
  ];
}
