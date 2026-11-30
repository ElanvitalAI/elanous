// kit/dispatch — DSP-DISPATCHER (대표 11-30 10:0x «디스패처 좋은 개념 · 지금 바로»). The ONE reader of graphs/policies/dispatch.yaml:
// who may assign (assigners · DSP only) · which worker KIND a seat is (local hand tab · remote hand · Claude hand · reserved TA run)
// · which worker kinds a ready cell goes to, in order (its deterministic difficulty tier · src/seat/model-by-difficulty.ts) ·
// where DSP hands what it does not own (boundaries). Pure: the live seat registry row and the cell facts come from the caller.
//
// S: assignment had two heads (the hand steward ⊕ TC's own hands) and each new worker kind brought its own routing rule
//    (claude-hands.yaml route) beside the model table (llm-accounts.yaml hand_models).
// C: one worker pool (HND) · one assigner · the model per tier already lives in llm-accounts.yaml.
// A: dispatchKindsFor(cell) = route.tiers[cellDifficulty(cell).tier] (never-dispatch kinds → none · claude-hand only for the
//    dispatch kinds claude-hands.yaml route allows) · workerKindOf(row) = the first declared kind whose match fits · lintDispatch
//    keeps dispatch.yaml ⊕ llm-accounts.yaml ⊕ claude-hands.yaml one table (same tier keys · claude-hand first exactly in
//    claude-hands route.tiers · a reserved kind never routed · TC never an assigner).
// 세 얼굴: 관측 = dispatchTableLines (tier · kinds · models — the one table) ⊕ the kind/tier on DSP's assignment line · 판단 근거 =
//          this file's rules only (no LLM) · 수복과 인계 = an unreadable file = errors named, never a throw.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { cellDifficulty, type DifficultyTier } from '../../seat/model-by-difficulty.js';

export const DISPATCH_TIERS: readonly DifficultyTier[] = ['hard', 'medium', 'easy'];
export type WorkerHost = 'local' | 'remote';
export interface WorkerKind {
  readonly id: string;
  readonly status: 'active' | 'reserved';
  /** Absent on a reserved kind. runtime: registry runtimes it covers · host: local/remote (absent = either). */
  readonly match?: { readonly runtime: readonly string[]; readonly host?: WorkerHost };
}
export interface DispatchMixPolicy {
  readonly minSamples: number;
  readonly revertPenalty: number;
  readonly reviewFindingPenalty: number;
  readonly floorWeight: number;
  readonly weights: Readonly<Record<DifficultyTier, Readonly<Record<string, number>>>>;
}
export interface DispatchPolicy {
  readonly assigners: readonly string[];
  readonly techResponder: string;
  readonly kinds: readonly WorkerKind[];
  readonly route: Readonly<Record<DifficultyTier, readonly string[]>>;
  readonly neverDispatchKinds: readonly string[];
  readonly mix?: DispatchMixPolicy;
  readonly boundaries: Readonly<Record<'cells_short' | 'workers_short' | 'tech_block' | 'run_failed' | 'landing', string>>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const ADDRESS = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const KIND_ID = /^[a-z][a-z0-9-]{0,31}$/u;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : []);
const BOUNDARY_KEYS = ['cells_short', 'workers_short', 'tech_block', 'run_failed', 'landing'] as const;

export const dispatchPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'dispatch.yaml');

/** Parse a dispatch.yaml document. errors non-empty = refused (policy null). */
export function parseDispatchPolicy(doc: unknown): { policy: DispatchPolicy | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(doc)) return { policy: null, errors: ['dispatch policy: not a mapping'] };
  if (doc.version !== 1) errors.push('version: must be 1');
  const assigners = strs(doc.assigners).map(s => s.toUpperCase());
  if (!assigners.length || assigners.some(a => !ADDRESS.test(a))) errors.push('assigners: a list of addresses');
  const techResponder = typeof doc.tech_responder === 'string' ? doc.tech_responder.trim().toUpperCase() : '';
  if (!ADDRESS.test(techResponder)) errors.push('tech_responder: an address');
  if (assigners.includes(techResponder)) errors.push(`tech_responder: ${techResponder} must not be an assigner (TC answers how, DSP assigns)`);
  const kinds: WorkerKind[] = [];
  const rawKinds = isObj(doc.workers) && Array.isArray(doc.workers.kinds) ? doc.workers.kinds : [];
  for (const [i, k] of rawKinds.entries()) {
    if (!isObj(k) || typeof k.id !== 'string' || !KIND_ID.test(k.id)) { errors.push(`workers.kinds[${i}]: id a lower-case word`); continue; }
    if (kinds.some(x => x.id === k.id)) { errors.push(`workers.kinds[${i}]: ${k.id} twice`); continue; }
    if (k.status !== 'active' && k.status !== 'reserved') { errors.push(`workers.kinds.${k.id}: status active | reserved`); continue; }
    if (k.status === 'reserved') { if (k.match !== undefined) errors.push(`workers.kinds.${k.id}: a reserved kind has no match yet`); kinds.push({ id: k.id, status: 'reserved' }); continue; }
    const m = isObj(k.match) ? k.match : {};
    const runtime = strs(m.runtime);
    if (!runtime.length) { errors.push(`workers.kinds.${k.id}: match.runtime a non-empty list`); continue; }
    if (m.host !== undefined && m.host !== 'local' && m.host !== 'remote') { errors.push(`workers.kinds.${k.id}: match.host local | remote`); continue; }
    kinds.push({ id: k.id, status: 'active', match: { runtime, ...(m.host ? { host: m.host as WorkerHost } : {}) } });
  }
  if (!kinds.length) errors.push('workers.kinds: at least one kind');
  const r = isObj(doc.route) ? doc.route : {};
  const tiers = isObj(r.tiers) ? r.tiers : {};
  const route = {} as Record<DifficultyTier, readonly string[]>;
  for (const t of DISPATCH_TIERS) {
    const row = strs(tiers[t]);
    if (!row.length) errors.push(`route.tiers.${t}: a non-empty list of worker kinds`);
    for (const id of row) {
      const k = kinds.find(x => x.id === id);
      if (!k) errors.push(`route.tiers.${t}: unknown worker kind ${id}`);
      else if (k.status === 'reserved') errors.push(`route.tiers.${t}: ${id} is reserved — never routed`);
    }
    if (new Set(row).size !== row.length) errors.push(`route.tiers.${t}: a kind twice`);
    route[t] = row;
  }
  for (const t of Object.keys(tiers)) if (!(DISPATCH_TIERS as readonly string[]).includes(t)) errors.push(`route.tiers.${t}: unknown tier (${DISPATCH_TIERS.join(' | ')})`);
  let mix: DispatchMixPolicy | undefined;
  if (doc.mix !== undefined) {
    const m = isObj(doc.mix) ? doc.mix : null;
    if (!m) {
      errors.push('mix: must be a mapping');
    } else {
      const minSamples = typeof m.min_samples === 'number' && Number.isInteger(m.min_samples) && m.min_samples >= 1 ? m.min_samples : null;
      if (minSamples === null) errors.push('mix.min_samples: integer >= 1');
      const revertPenalty = typeof m.revert_penalty === 'number' && Number.isFinite(m.revert_penalty) && m.revert_penalty >= 0 ? m.revert_penalty : null;
      if (revertPenalty === null) errors.push('mix.revert_penalty: non-negative number');
      const reviewFindingPenalty = typeof m.review_finding_penalty === 'number' && Number.isFinite(m.review_finding_penalty) && m.review_finding_penalty >= 0 ? m.review_finding_penalty : null;
      if (reviewFindingPenalty === null) errors.push('mix.review_finding_penalty: non-negative number');
      const floorWeight = typeof m.floor_weight === 'number' && Number.isInteger(m.floor_weight) && m.floor_weight >= 0 && m.floor_weight <= 50 ? m.floor_weight : null;
      if (floorWeight === null) errors.push('mix.floor_weight: integer 0..50');
      const rawWeights = isObj(m.weights) ? m.weights : null;
      const weights = {} as Record<DifficultyTier, Readonly<Record<string, number>>>;
      if (!rawWeights) {
        errors.push('mix.weights: must be a mapping');
      } else {
        for (const t of Object.keys(rawWeights)) {
          if (!(DISPATCH_TIERS as readonly string[]).includes(t)) errors.push(`mix.weights.${t}: unknown tier (${DISPATCH_TIERS.join(' | ')})`);
        }
        for (const t of DISPATCH_TIERS) {
          const row = isObj(rawWeights[t]) ? rawWeights[t] as Obj : null;
          if (!row) { errors.push(`mix.weights.${t}: mapping of worker kind → share`); continue; }
          const routed = route[t] ?? [];
          const routeBroken = errors.some(e => e.startsWith(`route.tiers.${t}:`));
          const parsed: Record<string, number> = {};
          let sum = 0;
          for (const [k, val] of Object.entries(row)) {
            if (!routeBroken && !routed.includes(k)) errors.push(`mix.weights.${t}.${k}: not in route.tiers.${t}`);
            if (typeof val !== 'number' || !Number.isInteger(val) || val < 1) errors.push(`mix.weights.${t}.${k}: integer >= 1`);
            else { parsed[k] = val; sum += val; }
          }
          if (!routeBroken) for (const k of routed) if (!(k in parsed)) errors.push(`mix.weights.${t}: missing routed kind ${k}`);
          if (Object.keys(parsed).length && sum !== 100) errors.push(`mix.weights.${t}: weights must sum to 100 (got ${sum})`);
          weights[t] = parsed;
        }
      }
      if (minSamples !== null && revertPenalty !== null && reviewFindingPenalty !== null && floorWeight !== null && rawWeights) {
        mix = { minSamples, revertPenalty, reviewFindingPenalty, floorWeight, weights };
      }
    }
  }
  const b = isObj(doc.boundaries) ? doc.boundaries : {};
  const boundaries = {} as Record<typeof BOUNDARY_KEYS[number], string>;
  for (const key of BOUNDARY_KEYS) {
    const v = typeof b[key] === 'string' ? (b[key] as string).trim().toUpperCase() : '';
    if (!ADDRESS.test(v)) errors.push(`boundaries.${key}: an address`);
    else if (assigners.includes(v)) errors.push(`boundaries.${key}: ${v} is the assigner itself`);
    boundaries[key] = v;
  }
  if (errors.length) return { policy: null, errors };
  return { policy: { assigners, techResponder, kinds, route, neverDispatchKinds: strs(r.never_dispatch_kinds), ...(mix ? { mix } : {}), boundaries }, errors };
}

export function loadDispatchPolicy(path = dispatchPolicyPath()): { policy: DispatchPolicy | null; errors: string[] } {
  if (!existsSync(path)) return { policy: null, errors: [`dispatch policy missing: ${path}`] };
  try { return parseDispatchPolicy(parse(readFileSync(path, 'utf8'))); } catch (error) { return { policy: null, errors: [`dispatch policy unreadable: ${String(error).slice(0, 160)}`] }; }
}

/** May `seat` assign a worker a cell? Only the assigners (DSP) — TC answers how, never who. */
export const isAssigner = (seat: string, policy: DispatchPolicy): boolean => policy.assigners.includes(seat.trim().toUpperCase());

/** A worker's kind from its seat registry row (runtime · host). host absent / equal to `localHost` = local. Reserved kinds never match. */
export function workerKindOf(row: { readonly runtime?: string | null; readonly host?: string | null }, policy: DispatchPolicy, localHost: string): string | null {
  const runtime = (row.runtime ?? '').trim().toLowerCase();
  if (!runtime) return null;
  const host: WorkerHost = !row.host || row.host.trim().toLowerCase() === localHost.trim().toLowerCase() ? 'local' : 'remote';
  for (const k of policy.kinds) {
    if (k.status !== 'active' || !k.match) continue;
    if (!k.match.runtime.includes(runtime)) continue;
    if (k.match.host && k.match.host !== host) continue;
    return k.id;
  }
  return null;
}

export interface DispatchCell {
  readonly id: string;
  readonly paths: readonly string[];
  readonly dispatchKind?: string;
  readonly priorAttempts?: number;
  readonly staleBase?: boolean;
}

/** The worker kinds a ready cell goes to, in order — its difficulty tier's row · a never-dispatch kind → none · claude-hand
 *  only when the cell's dispatch kind is one claude-hands.yaml route allows (absent dispatch kind = a code cell). */
export function dispatchKindsFor(cell: DispatchCell, policy: DispatchPolicy, claudeDispatchKinds: readonly string[]): { readonly tier: DifficultyTier; readonly kinds: readonly string[]; readonly why: string } {
  const d = cellDifficulty({ cellId: cell.id, paths: cell.paths, ...(cell.priorAttempts !== undefined ? { priorAttempts: cell.priorAttempts } : {}), ...(cell.staleBase !== undefined ? { staleBase: cell.staleBase } : {}) });
  if (cell.dispatchKind && policy.neverDispatchKinds.includes(cell.dispatchKind)) return { tier: d.tier, kinds: [], why: `${cell.dispatchKind} cell — never dispatched` };
  const claudeOk = cell.dispatchKind === undefined || claudeDispatchKinds.includes(cell.dispatchKind);
  const kinds = policy.route[d.tier].filter(k => k !== 'claude-hand' || claudeOk);
  return { tier: d.tier, kinds, why: `${d.tier} (${d.reasons.join(', ')})` };
}

/** Pick the worker for a cell: the first kind of its row with an idle worker (idle workers in the caller's order · longest idle
 *  first). null = no idle worker of any routed kind → the `workers_short` boundary. */
export function pickWorker(cell: DispatchCell, idle: ReadonlyArray<{ readonly seat: string; readonly kind: string | null }>, policy: DispatchPolicy, claudeDispatchKinds: readonly string[]): { readonly seat: string; readonly kind: string; readonly tier: DifficultyTier; readonly why: string } | { readonly seat: null; readonly to: string; readonly tier: DifficultyTier; readonly why: string } {
  const r = dispatchKindsFor(cell, policy, claudeDispatchKinds);
  for (const kind of r.kinds) {
    const w = idle.find(x => x.kind === kind);
    if (w) return { seat: w.seat, kind, tier: r.tier, why: r.why };
  }
  return { seat: null, to: r.kinds.length ? policy.boundaries.workers_short : policy.boundaries.cells_short, tier: r.tier, why: r.kinds.length ? `${r.why} — no idle ${r.kinds.join(' / ')}` : r.why };
}

/**
 * HAND-MIX-FROM-ATTRIBUTION: mix-weighted worker picker over the cell's routed kinds.
 * Picks the idle routed kind with the largest positive deficit (targetShare - actualShare) given `recentByKind` counts
 * for this tier (ties broken by route.tiers order, then longest-idle caller order). Falls back to `pickWorker` if `policy.mix` is absent.
 */
export function pickWorkerByMix(
  cell: DispatchCell,
  idle: ReadonlyArray<{ readonly seat: string; readonly kind: string | null }>,
  policy: DispatchPolicy,
  claudeDispatchKinds: readonly string[],
  recentByKind: Readonly<Record<string, number>> = {},
): { readonly seat: string; readonly kind: string; readonly tier: DifficultyTier; readonly why: string } | { readonly seat: null; readonly to: string; readonly tier: DifficultyTier; readonly why: string } {
  if (!policy.mix) return pickWorker(cell, idle, policy, claudeDispatchKinds);
  const r = dispatchKindsFor(cell, policy, claudeDispatchKinds);
  const tierWeights = policy.mix.weights[r.tier];
  const available = r.kinds.filter(kind => idle.some(w => w.kind === kind));
  if (!available.length) {
    return { seat: null, to: r.kinds.length ? policy.boundaries.workers_short : policy.boundaries.cells_short, tier: r.tier, why: r.kinds.length ? `${r.why} — no idle ${r.kinds.join(' / ')}` : r.why };
  }
  const weightSum = available.reduce((acc, k) => acc + (tierWeights[k] ?? 0), 0);
  const totalRecent = available.reduce((acc, k) => acc + Math.max(0, recentByKind[k] ?? 0), 0);
  let bestKind = available[0]!;
  let bestDeficit = -Infinity;
  for (const kind of available) {
    const target = weightSum > 0 ? (tierWeights[kind] ?? 0) / weightSum : 1 / available.length;
    const actual = totalRecent > 0 ? Math.max(0, recentByKind[kind] ?? 0) / totalRecent : 0;
    const deficit = target - actual;
    if (deficit > bestDeficit + 1e-9) { bestDeficit = deficit; bestKind = kind; }
  }
  const w = idle.find(x => x.kind === bestKind)!;
  return { seat: w.seat, kind: bestKind, tier: r.tier, why: `${r.why} · mix ${tierWeights[bestKind] ?? 0}%` };
}

/** The three files as ONE table: problems when dispatch.yaml ⊕ llm-accounts.yaml hand_models.tiers ⊕ claude-hands.yaml route
 *  disagree. `llmTiers` = hand_models.tiers (null = the pack states none · then only the claude rule is checked). */
export function lintDispatch(policy: DispatchPolicy, ctx: { readonly llmTiers: Readonly<Record<string, readonly string[]>> | null; readonly claudeTiers: readonly string[] }): string[] {
  const out: string[] = [];
  if (ctx.llmTiers) {
    const keys = Object.keys(ctx.llmTiers).sort().join(',');
    if (keys !== [...DISPATCH_TIERS].sort().join(',')) out.push(`route.tiers keys ${[...DISPATCH_TIERS].join('|')} ≠ llm-accounts hand_models.tiers ${keys}`);
  }
  for (const t of DISPATCH_TIERS) {
    const first = policy.route[t][0] === 'claude-hand';
    const wanted = ctx.claudeTiers.includes(t);
    if (first !== wanted) out.push(`route.tiers.${t}: claude-hand ${first ? 'is' : 'is not'} first but claude-hands.yaml route.tiers ${wanted ? 'lists' : 'does not list'} ${t}`);
  }
  return out;
}

/** The one table people read: `tier · worker kinds → models` (hand models from llm-accounts · the Claude model from claude-hands). */
export function dispatchTableLines(policy: DispatchPolicy, ctx: { readonly llmTiers: Readonly<Record<string, readonly string[]>> | null; readonly claudeModel: string }): string[] {
  return DISPATCH_TIERS.map(t => `${t}\t${policy.route[t].map(k => (k === 'claude-hand' ? `${k}(${ctx.claudeModel})` : `${k}(${(ctx.llmTiers?.[t] ?? []).join('>') || 'code default'})`)).join(' → ')}`);
}
