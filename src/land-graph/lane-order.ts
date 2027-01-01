// Land graph lane order — the order the land graph walks, the hot-file lanes and the slot advice (CODE-BODY-TO-KIND · was the
// land-steward's train.ts ⊕ policy.ts). Every choice is the policy pack's (graphs/loop-agents/<agent>/policies.yaml, decision
// 11-27 «lane order = YAML policy»):
//   lane_order.mode   train | pr-number — pr-number = the body's own landOrder (churn victims → PR number)
//   lane_order.train  { keys: [priority | ready | wait | unblocks | churn | age …], priority: <regex> } — what «train» means (knowhow T3 · T9)
//                     the PR number is never a key (LAND-ORDER-NO-PR-NUMBER 대표 12-01) — a pack naming `number` is refused
//   lane_order.pins   explicit order inside one hot-file lane (the listed PRs keep their slots, take them in the pinned sequence)
// Missing file / bad YAML / unknown mode / train without keys → null → the body's built-in order (never a guessed default).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import landStewardPolicy from '../../graphs/loop-agents/land-steward/policies.yaml';
import type { LedgerRow, PrInfo, RefusalClass } from './land-graph.js';
import { declaredAfter } from './declared-order.js';
import { refusalEvents } from './refusal-reader.js';
import { loadIncidentPolicy as loadIncidentPolicyAt, type IncidentPolicy } from './refusal-incident.js';
import type { OverlapMap } from '../kit/feature-overlap/index.js';
import { topologicalLandOrder, type OverlapOpsPolicy } from '../kit/feature-overlap/claim-ops.js';

/** Refusal classes that mean «another PR on the same files moved main under this one» (hot-file churn). */
export const CHURN_REFUSALS: RefusalClass[] = ['stale-base-revert', 'merge-conflict', 'main-moved-overlap'];
/** ④ The hot-file-churn signal counts only what smart-merge could NOT merge: a churn refusal no refresh took (no finisher ·
 *  cross-repo), a refusal handed to smart-merge whose refresh never ran on that head (no `smart-merge` row for the PR·head in
 *  `rows` — finisher slots full / deduped: it stays churn until a refresh outcome exists), or a semantic-conflict refresh. */
// REPAIR-LANE ① (12-01 08:40: «churn 40 in 2 h» = 28 rows of the same 4 PRs re-recorded each tick): a churn event counts ONCE
// per (PR · head · class/result) — the first such row in `rows` · `persist` rows (a re-reported book outcome) never count.
const churnKey = (r: Pick<LedgerRow, 'event' | 'cls' | 'result' | 'pr' | 'head'>) => `${r.pr}@${r.head}:${r.event === 'smart-merge' ? `sm:${r.result}` : r.cls}`;
export const isChurnRow = (r: Pick<LedgerRow, 'event' | 'cls' | 'autoMerge' | 'result' | 'synthetic' | 'pr' | 'head' | 'persist'>,
  rows: readonly Pick<LedgerRow, 'event' | 'pr' | 'head' | 'cls' | 'result' | 'synthetic' | 'autoMerge' | 'persist'>[] = []): boolean => !r.synthetic && !r.persist && (
  (r.event === 'refused' && !!r.cls && CHURN_REFUSALS.includes(r.cls) && (!r.autoMerge || !rows.some(x => x.event === 'smart-merge' && x.pr === r.pr && x.head === r.head)))
  || (r.event === 'smart-merge' && r.result === 'semantic-conflict'))
  && (() => { const k = churnKey(r); const first = rows.find(x => !x.synthetic && !x.persist && x.event === r.event && churnKey(x) === k); return !first || first === r; })();
const churnWindowMs = landStewardPolicy.lane_order.churn_window_ms;

/**
 * Land order (THROUGHPUT-CONTROLLER · hot-file lanes · 11-26: #40285 refused 5× in one evening): a PR refused for churn
 * on an OLDER head in the last 2 h has since merged main — it is the freshest PR in its lane. It lands first, before a
 * lane-mate makes it stale again. The others go by wait time (LAND-ORDER-NO-PR-NUMBER 대표 12-01 14:2x «PR 번호 순 = 잘못된
 * 규칙»): a head ready to land the longest first · then the PR other PRs wait on · then the input order (the PR number is
 * never a key). The same-files overlap guard still lands one PR per file per tick.
 */
export function landOrder(prs: readonly PrInfo[], rows: readonly LedgerRow[], nowMs: number): PrInfo[] {
  const refreshed = churnVictims(prs, rows, nowMs);
  const since = readySinceMap(prs, rows); const unblocks = unblocksOf(prs);
  return [...prs].sort((a, b) => (refreshed.get(b.number) ?? 0) - (refreshed.get(a.number) ?? 0)
    || byWait(since.get(a.number), since.get(b.number)) || (unblocks.get(b.number) ?? 0) - (unblocks.get(a.number) ?? 0));
}

/** «Waiting to land» signals of a head: a land decision, or a wait the land line imposed on a landable head (slots full · same
 *  files landed this tick · a land or finisher already in flight). */
const READY_WAIT = /^slots \d+ full$|^same files landed this tick$|^land in flight$|^finisher in flight|^tick budget spent/u;
export const isReadyRow = (r: LedgerRow) => r.event === 'decision' && (r.action === 'land' || (r.action === 'wait' && READY_WAIT.test(r.why ?? '')));
/** LAND-ORDER-NO-PR-NUMBER: PR → when its CURRENT head first became ready to land (ledger) · absent = not ready yet (createdAt is never it). */
export function readySinceMap(prs: readonly PrInfo[], rows: readonly LedgerRow[]): Map<number, number> {
  const heads = new Map(prs.map(p => [p.number, p.head] as const)); const out = new Map<number, number>();
  for (const r of rows) {
    if (heads.get(r.pr) !== r.head || !isReadyRow(r)) continue;
    const t = Date.parse(r.at);
    if (Number.isFinite(t) && (!out.has(r.pr) || t < out.get(r.pr)!)) out.set(r.pr, t);
  }
  return out;
}
/** Ready first, then the oldest ready-since first (0 = tie). */
export const byWait = (a: number | undefined, b: number | undefined): number => (a === undefined ? (b === undefined ? 0 : 1) : b === undefined ? -1 : a - b);
/** PR → open PRs that wait on it (a body «after: #N» line · a PR stacked on its branch). */
export function unblocksOf(prs: readonly PrInfo[]): Map<number, number> {
  const out = new Map<number, number>();
  const byRef = new Map(prs.filter(p => p.headRef && !p.crossRepo).map(p => [p.headRef!, p.number] as const));
  for (const p of prs) {
    if (p.state !== 'OPEN') continue;
    const waitsOn = new Set(declaredAfter(p.body ?? ''));
    const parent = p.base !== 'main' ? byRef.get(p.base) : undefined;
    if (parent !== undefined) waitsOn.add(parent);
    for (const n of waitsOn) if (n !== p.number) out.set(n, (out.get(n) ?? 0) + 1);
  }
  return out;
}
/** LAND-ORDER-NO-PR-NUMBER ③: the tick report's «order basis» line — the first `top` PRs of this tick's order and each key value. The tick supplies current readiness; history supplies wait age. */
export function orderBasis(ordered: readonly PrInfo[], rows: readonly LedgerRow[], nowMs: number, priority: RegExp | null = null, top = 3, ready?: ReadonlySet<number>): string {
  const since = readySinceMap(ordered, rows); const unblocks = unblocksOf(ordered); const churn = churnVictims(ordered, rows, nowMs);
  const items = ordered.filter(p => p.state === 'OPEN' && !p.draft).slice(0, top).map(p => {
    const isReady = ready?.has(p.number) ?? since.has(p.number);
    const s = isReady ? since.get(p.number) : undefined;
    const p0 = priority ? (isPriority(p, priority) ? 1 : 0) : '-';
    return `#${p.number} p0=${p0} ready=${isReady ? 1 : 0} wait=${s === undefined ? '-' : `${Math.max(0, Math.round((nowMs - s) / 60_000))}m`} unblocks=${unblocks.get(p.number) ?? 0} churn=${churn.get(p.number) ?? 0}`;
  });
  return items.length ? `order basis: ${items.join(' · ')}` : 'order basis: no open PR';
}
/** A priority PR (roster P0 · crown directive): its title or a label matches the pack's priority pattern. */
export const isPriority = (p: PrInfo, re: RegExp): boolean => re.test(p.title) || (p.labels ?? []).some(l => re.test(l));
/** PR → churn refusals in the window, for PRs refused for churn on an OLDER head and not on the current one (fresh in their lane). */
export function churnVictims(prs: readonly PrInfo[], rows: readonly LedgerRow[], nowMs: number): Map<number, number> {
  const victims = new Map<number, number>();
  const refusals = refusalEvents(rows, [], Number.NEGATIVE_INFINITY, nowMs + 1).filter(r => r.cls && CHURN_REFUSALS.includes(r.cls));
  for (const r of refusalEvents(rows, [], nowMs - churnWindowMs, nowMs + 1)) {
    if (!r.cls || !CHURN_REFUSALS.includes(r.cls)) continue;
    victims.set(r.pr, (victims.get(r.pr) ?? 0) + 1);
  }
  const out = new Map<number, number>();
  for (const p of prs) {
    if (!victims.has(p.number)) continue;
    if (refusals.some(r => r.pr === p.number && r.head === p.head)) continue;
    out.set(p.number, victims.get(p.number)!);
  }
  return out;
}

export type OrderKey = 'churn' | 'priority' | 'ready' | 'wait' | 'unblocks' | 'age';
const ORDER_KEYS: readonly OrderKey[] = ['churn', 'priority', 'ready', 'wait', 'unblocks', 'age'];
export interface TrainSpec { readonly keys: readonly OrderKey[]; readonly priority: RegExp | null }
export interface LanePin { readonly file: string; readonly prs: readonly number[] }
export interface LandPolicy { readonly laneOrder: { readonly mode: 'train' | 'pr-number'; readonly pins: readonly LanePin[]; readonly train?: TrainSpec | null } }
export type OrderFn = (prs: readonly PrInfo[], rows: readonly LedgerRow[], nowMs: number) => PrInfo[];

export const landPolicyPath = (root = resolve(import.meta.dir, '../..'), agent = 'land-steward'): string => join(root, 'graphs', 'loop-agents', agent, 'policies.yaml');

function parseTrain(raw: unknown): TrainSpec | null {
  const t = raw as { keys?: unknown; priority?: unknown } | null;
  const keys = Array.isArray(t?.keys) ? t.keys.filter((k): k is OrderKey => (ORDER_KEYS as readonly unknown[]).includes(k)) : [];
  if (!keys.length || keys.length !== (t?.keys as unknown[]).length) return null; // an unknown key refuses the spec (never a partial order)
  let priority: RegExp | null = null;
  if (typeof t?.priority === 'string' && t.priority) { try { priority = new RegExp(t.priority, 'iu'); } catch { return null; } }
  if (keys.includes('priority') && !priority) return null;
  return { keys, priority };
}

/** Parse the pack. Unknown mode or malformed pins are dropped (never guessed); no lane_order → null. */
export function parseLandPolicy(text: string): LandPolicy | null {
  let j: { lane_order?: { mode?: unknown; pins?: unknown; train?: unknown } } | null;
  try { j = parse(text) as typeof j; } catch { return null; }
  const lo = j?.lane_order;
  if (!lo || (lo.mode !== 'train' && lo.mode !== 'pr-number')) return null;
  const pins = (Array.isArray(lo.pins) ? lo.pins : []).flatMap((p: unknown) => {
    const x = p as { file?: unknown; prs?: unknown };
    // a PR listed twice is listed once (first place wins) — the order stays a permutation of the open PRs
    const prs = [...new Set(Array.isArray(x?.prs) ? x.prs.filter((n): n is number => Number.isInteger(n) && (n as number) > 0) : [])];
    return typeof x?.file === 'string' && x.file && prs.length >= 2 ? [{ file: x.file, prs }] : [];
  });
  const train = lo.train === undefined ? null : parseTrain(lo.train);
  return { laneOrder: { mode: lo.mode, pins, ...(train ? { train } : {}) } };
}

export function loadLandPolicy(path = landPolicyPath()): LandPolicy | null {
  try { return existsSync(path) ? parseLandPolicy(readFileSync(path, 'utf8')) : null; } catch { return null; }
}

/** The train order a spec defines: each key in turn (churn = most churn refusals first · priority = a title or label matching
 *  the pattern first · ready = a head ready to land (GREEN receipt ⊕ review · ledger) first · wait = ready the longest first ·
 *  unblocks = most open PRs waiting on it first · age = oldest createdAt first). Ties keep the input order — never the PR number. */
export function trainOrderOf(spec: TrainSpec): OrderFn {
  return (prs, rows, nowMs) => {
    const churn = spec.keys.includes('churn') ? churnVictims(prs, rows, nowMs) : new Map<number, number>();
    const since = spec.keys.includes('ready') || spec.keys.includes('wait') ? readySinceMap(prs, rows) : new Map<number, number>();
    const unblocks = spec.keys.includes('unblocks') ? unblocksOf(prs) : new Map<number, number>();
    const by: Record<OrderKey, (a: PrInfo, b: PrInfo) => number> = {
      churn: (a, b) => (churn.get(b.number) ?? 0) - (churn.get(a.number) ?? 0),
      priority: (a, b) => (isPriority(a, spec.priority!) ? 0 : 1) - (isPriority(b, spec.priority!) ? 0 : 1),
      ready: (a, b) => (since.has(a.number) ? 0 : 1) - (since.has(b.number) ? 0 : 1),
      wait: (a, b) => byWait(since.get(a.number), since.get(b.number)),
      unblocks: (a, b) => (unblocks.get(b.number) ?? 0) - (unblocks.get(a.number) ?? 0),
      age: (a, b) => (a.createdAt ? Date.parse(a.createdAt) : Number.MAX_SAFE_INTEGER) - (b.createdAt ? Date.parse(b.createdAt) : Number.MAX_SAFE_INTEGER),
    };
    return [...prs].sort((a, b) => { for (const k of spec.keys) { const d = by[k](a, b); if (d) return d; } return 0; });
  };
}

/** Re-sequence each pinned lane inside the slots its PRs hold in `base` (other PRs untouched). */
function withPins(base: OrderFn, pins: readonly LanePin[]): OrderFn {
  return (prs, rows, nowMs) => {
    const out = base(prs, rows, nowMs);
    for (const pin of pins) {
      const inLane = (p: PrInfo) => pin.prs.includes(p.number) && p.files.includes(pin.file);
      const slots = out.map((p, i) => (inLane(p) ? i : -1)).filter(i => i >= 0);
      const seq = pin.prs.map(n => out.find(p => p.number === n && inLane(p))).filter((p): p is PrInfo => !!p);
      slots.forEach((slot, k) => { out[slot] = seq[k]!; });
    }
    return out;
  };
}

/** The base order of a pack: train (its spec) · pr-number (the body's landOrder) · train without a spec → the body's order. */
const baseOrder = (policy: LandPolicy): OrderFn => (policy.laneOrder.mode === 'train' && policy.laneOrder.train ? trainOrderOf(policy.laneOrder.train) : landOrder);

/** The agent's live order: the pack's base mode, then its pins. */
export function policyOrder(policy: LandPolicy): OrderFn {
  return withPins(baseOrder(policy), policy.laneOrder.pins);
}

/** Every land run (the land-graph CLI · agent shadow/off): the body's own landOrder, reordered ONLY by explicit pins —
 *  no pins → null (the body's order exactly as before the pack · Terra #40447 must-fix 1). The pack's `mode` is the
 *  agent's live choice, never a global default. */
export function pinOrder(policy: LandPolicy | null): OrderFn | null {
  return policy && policy.laneOrder.pins.length ? withPins(landOrder, policy.laneOrder.pins) : null;
}

/** FEATURE-OVERLAP-AT-CLAIM ④: layer overlap-graph topological landing order on top of a base order so the PR whose
 *  landing reduces the most remaining overlap conflicts goes first (respecting strong serialize precedence). */
export function overlapTopologicalOrder(base: OrderFn, map: Pick<OverlapMap, 'nodes' | 'edges'>, ops: OverlapOpsPolicy): OrderFn {
  return (prs, rows, nowMs) => topologicalLandOrder(base(prs, rows, nowMs), map, ops).order;
}

export interface Lane { file: string; prs: number[] }
const IGNORE = (f: string) => /\.md$/iu.test(f) || f.startsWith('docs/');
/** Hot-file lanes among open PRs, drafts included (a draft on the same file still churns its lane-mates) · docs never count · widest first. */
export function lanes(prs: readonly PrInfo[]): Lane[] {
  const by = new Map<string, number[]>();
  for (const p of prs) if (p.state === 'OPEN') for (const f of p.files) if (!IGNORE(f)) by.set(f, [...(by.get(f) ?? []), p.number]);
  return [...by.entries()].filter(([, n]) => n.length >= 2).map(([file, n]) => ({ file, prs: n.sort((a, b) => a - b) }))
    .sort((a, b) => b.prs.length - a.prs.length || a.file.localeCompare(b.file));
}

export interface SlotAdvice { slots: number; advise: number; why: string }
/** Advice only (knowhow T6): +1 when ready PRs waited for a slot while the last hour landed under the lands target. */
export function slotAdvice(slots: number, waitingForSlot: number, landsLastHour: number, kpi: number): SlotAdvice {
  if (waitingForSlot > 0 && landsLastHour < kpi) return { slots, advise: slots + 1, why: `${waitingForSlot} ready PR(s) waited for a slot while the last hour landed ${landsLastHour} < ${kpi} — land.graph.slots ${slots} → ${slots + 1} (TC)` };
  return { slots, advise: slots, why: waitingForSlot ? `${waitingForSlot} wait for a slot · lands/h ${landsLastHour} ≥ ${kpi}` : 'no PR waits for a slot' };
}

/** INCIDENT-ONE-OWNER-CLOCK: the pack's `incident:` section (one refusal = one case · owner · clock · ladder) · null = off. */
export function loadIncidentPolicy(path = landPolicyPath()): IncidentPolicy | null {
  return loadIncidentPolicyAt(path);
}
