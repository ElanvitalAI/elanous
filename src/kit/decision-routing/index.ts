// kit/decision-routing — DECISION-TIERS-COORDINATOR-OWN (0.4.4 P0 · 대표 12-02 14:4x «조율자가 충분히 처리해야 할 것들은 직접 처리가
// 되게 하고 OP 가 결정해야 할 것을 줄여주세요»). 우산 = 내부 문서 `DECISION-TIERS`.
//
// S: every loop's «권한 밖 → L0» went to ONE address (OP = every supervisor's L0) — 302 decision mails to OP on 12-02 by 14:1x, more
//    than half of them a coordinator's to close (voice folded on an LLM error · claim failed · pregate stuck · loop exception · tech block).
// C: the route was «the sender's up», not «the decision's kind». The kind → owner table lived nowhere.
// A: graphs/policies/decision-routing.yaml (kinds · signals · first_class) ⊕ this pure kit. A producer asks `routeDecision` with
//    the kind (or the signal head it already has) and its old target as `fallback`; the answer names the owner, tier and due.
//    Fail-open: no policy / unknown kind → the fallback (today's behaviour) — routing never drops a decision.
//
// Three faces:
//   observe = the route's `reason` (kind · tier · why this address) rides the producer's mail head «[결정 · 위임 → X · N분]»
//   decision basis = the YAML row (owner = R&R A when `domain` is written · lint checks it) — never a constant here
//   repair & handoff = a delegated decision past due climbs owner → up → OP → CROWN (`ladderNext`) · first_class always reaches OP
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const DECISION_ROUTING_PATH = join(import.meta.dir, '../../../graphs/policies/decision-routing.yaml');

export type DecisionTier = 'auto' | 'delegated' | 'first_class';
export const DECISION_TIERS: readonly DecisionTier[] = ['auto', 'delegated', 'first_class'];

export interface DecisionKind {
  readonly kind: string; readonly tier: DecisionTier; readonly owner: string; readonly dueMin: number;
  readonly domain: string | null; readonly selfFallback: string | null; readonly means: string;
}
export interface DecisionSignal { readonly match: RegExp; readonly source: string; readonly kind: string }
export interface DecisionRouting {
  readonly kinds: ReadonlyMap<string, DecisionKind>;
  readonly signals: readonly DecisionSignal[];
  readonly crownCategories: ReadonlySet<string>;
  readonly ladder: readonly string[];
  readonly tierDueMin: Readonly<Record<DecisionTier, number>>;
}
export interface DecisionRoute {
  /** The resolved kind (null = not routed — `to` is the caller's fallback). */
  readonly kind: string | null;
  readonly tier: DecisionTier | 'unrouted';
  /** The address the decision goes to now. */
  readonly to: string;
  readonly dueMin: number;
  /** True when `to` differs from the caller's fallback (the decision left the old L0). */
  readonly rerouted: boolean;
  readonly reason: string;
}

const up = (s: unknown): string => (typeof s === 'string' ? s.trim().toUpperCase() : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Parse the policy. Structural errors are returned (lint is fail-closed) — readers use `loadDecisionRouting` (null on error). */
export function parseDecisionRouting(text: string): { routing: DecisionRouting | null; errors: string[] } {
  const errors: string[] = [];
  let raw: Record<string, unknown>;
  try { raw = obj(parse(text)); } catch (e) { return { routing: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (raw.schema !== 'decision-routing/1') errors.push(`schema: expected decision-routing/1, got ${String(raw.schema)}`);
  const tiersRaw = obj(raw.tiers);
  const tierDueMin = { auto: 0, delegated: 30, first_class: 30 } as Record<DecisionTier, number>;
  for (const t of DECISION_TIERS) {
    const d = obj(tiersRaw[t]).due_min;
    if (typeof d === 'number' && d >= 0) tierDueMin[t] = d; else errors.push(`tiers.${t}.due_min: a number ≥ 0 required`);
  }
  const kinds = new Map<string, DecisionKind>();
  for (const [kind, v] of Object.entries(obj(raw.kinds))) {
    const r = obj(v);
    const tier = r.tier as DecisionTier;
    if (!DECISION_TIERS.includes(tier)) { errors.push(`kinds.${kind}.tier: one of ${DECISION_TIERS.join('|')}`); continue; }
    const owner = up(r.owner);
    if (!owner) { errors.push(`kinds.${kind}.owner: required`); continue; }
    const due = typeof r.due_min === 'number' && r.due_min >= 0 ? r.due_min : tierDueMin[tier];
    kinds.set(kind, { kind, tier, owner, dueMin: due, domain: typeof r.domain === 'string' && r.domain.trim() ? r.domain.trim() : null,
      selfFallback: up(r.self_fallback) || null, means: typeof r.means === 'string' ? r.means : '' });
  }
  const signals: DecisionSignal[] = [];
  for (const [i, v] of (Array.isArray(raw.signals) ? raw.signals : []).entries()) {
    const r = obj(v); const source = typeof r.match === 'string' ? r.match : ''; const kind = typeof r.kind === 'string' ? r.kind : '';
    if (!source || !kind) { errors.push(`signals[${i}]: match and kind required`); continue; }
    if (!kinds.has(kind)) { errors.push(`signals[${i}]: unknown kind ${kind}`); continue; }
    try { signals.push({ match: new RegExp(source, 'i'), source, kind }); } catch { errors.push(`signals[${i}]: bad regex ${source}`); }
  }
  const fc = obj(raw.first_class);
  const crownCategories = new Set((Array.isArray(fc.crown_categories) ? fc.crown_categories : []).map(c => String(c).trim().toLowerCase()).filter(Boolean));
  const ladderRaw = obj(raw.escalation).ladder;
  const ladder = Array.isArray(ladderRaw) ? ladderRaw.map(up).filter(Boolean) : ['OWNER', 'UP', 'OP', 'CROWN'];
  if (!kinds.size) errors.push('kinds: at least one kind');
  return { routing: errors.length && !kinds.size ? null : { kinds, signals, crownCategories, ladder, tierDueMin }, errors };
}

let cache: { routing: DecisionRouting | null; at: number } | null = null;
/** Cached (60 s) live read · null on any error (callers fall back to today's target). */
export function loadDecisionRouting(path: string = DECISION_ROUTING_PATH, nowMs = Date.now()): DecisionRouting | null {
  if (path === DECISION_ROUTING_PATH && cache && nowMs - cache.at < 60_000) return cache.routing;
  let routing: DecisionRouting | null = null;
  try { routing = parseDecisionRouting(readFileSync(path, 'utf8')).routing; } catch { routing = null; }
  if (path === DECISION_ROUTING_PATH) cache = { routing, at: nowMs };
  return routing;
}
export function resetDecisionRoutingCacheForTest(): void { cache = null; }

/** The kind a signal head names (first matching row) · null = no row. */
export function kindOfSignal(routing: DecisionRouting | null, signal: string | undefined): string | null {
  if (!routing || !signal) return null;
  return routing.signals.find(s => s.match.test(signal.trim()))?.kind ?? null;
}

export interface RouteInput {
  /** The decision kind (a `kinds:` key) — or leave it out and give `signal`. */
  readonly kind?: string | null;
  /** A producer's reason head (steward row reason · incident key · …) — resolved through `signals:`. */
  readonly signal?: string;
  /** decisions raise --category — a crown category is first_class whatever the kind. */
  readonly category?: string;
  /** The sender — a decision is never routed back to its own sender (self_fallback, else the fallback). */
  readonly from?: string;
  /** Where the producer sent it before this kit (its L0 · OP) — the answer when nothing routes. */
  readonly fallback: string;
}

/** Pure: where one decision goes. Never throws · never returns an empty address. */
export function routeDecision(routing: DecisionRouting | null, input: RouteInput): DecisionRoute {
  const fallback = up(input.fallback) || 'OP';
  const from = up(input.from);
  const keep = (reason: string): DecisionRoute => ({ kind: null, tier: 'unrouted', to: fallback, dueMin: routing?.tierDueMin.delegated ?? 30, rerouted: false, reason });
  if (!routing) return keep('결정 라우팅 정책 없음 — 보낸 이의 L0');
  const category = (input.category ?? '').trim().toLowerCase();
  if (category && routing.crownCategories.has(category)) {
    const to = fallback === 'CROWN' || fallback === 'CEO' ? fallback : 'OP';
    return { kind: 'crown', tier: 'first_class', to, dueMin: routing.tierDueMin.first_class, rerouted: to !== fallback, reason: `분류 ${category} = 일급(대표 몫 · OP 경유)` };
  }
  const kindName = input.kind?.trim() || kindOfSignal(routing, input.signal);
  if (!kindName) return keep(input.signal ? `신호 ${input.signal.slice(0, 40)} — 표에 없음(보낸 이의 L0)` : '종류 없음 — 보낸 이의 L0');
  const k = routing.kinds.get(kindName);
  if (!k) return keep(`없는 종류 ${kindName} — 보낸 이의 L0`);
  let to = k.owner; let why = `${k.kind} = ${k.tier} · 주인 ${k.owner}`;
  if (from && to === from) { to = k.selfFallback ?? fallback; why += ` · 보낸 이가 주인 → ${to}`; }
  return { kind: k.kind, tier: k.tier, to, dueMin: k.dueMin, rerouted: to !== fallback, reason: why };
}

/** Convenience: the live policy's answer (cached read · fail-open). */
export function routeDecisionLive(input: RouteInput): DecisionRoute {
  return routeDecision(loadDecisionRouting(), input);
}

/** The mail head a rerouted decision carries — «[결정 · 위임 → DSP · 10분]» (empty when not rerouted: the old head stays). */
export function routeHead(route: DecisionRoute): string {
  if (!route.rerouted || !route.kind) return '';
  const tier = route.tier === 'auto' ? '자동' : route.tier === 'delegated' ? '위임' : '일급';
  return `[결정 · ${tier} ${route.kind} → ${route.to}${route.dueMin > 0 ? ` · ${route.dueMin}분` : ''}] `;
}

/** The ladder step after `current` for a decision past due: owner → up → OP → CROWN (null = top). `upOf` = liaison-map actors.up. */
export function ladderNext(current: string, upOf: (address: string) => string | null): string | null {
  const c = up(current);
  if (c === 'CROWN' || c === 'CEO') return null;
  if (c === 'OP') return 'CROWN';
  const parent = up(upOf(c) ?? '');
  return parent && parent !== c ? parent : 'OP';
}

/** The signal a folded loop voice raises: an LLM cause (error · none · 401) is LLM supply (GUARDIAN), else loop health (RUN-DOCTOR). */
export function foldSignal(why: string): string {
  return /LLM/i.test(why) ? `voice-folded:llm:${why.slice(0, 40)}` : `voice-folded:${why.slice(0, 40)}`;
}

/** Where a folded voice's «판단 요청» goes (live policy · fail-open = `fallback`, today's L0). */
export function foldTarget(why: string, from: string, fallback: string): DecisionRoute {
  return routeDecisionLive({ signal: foldSignal(why), from, fallback });
}

/** Escalation targets an LLM voice may name (`{"cmd":"escalate","to":…}`) — every owner of the table · OP. Unknown → null. */
export function escalationOwner(routing: DecisionRouting | null, to: unknown, self: string): string | null {
  const t = up(to);
  if (!t || !routing || t === up(self)) return null;
  if (t === 'OP') return 'OP';
  for (const k of routing.kinds.values()) if (k.owner === t && k.owner !== 'CROWN') return t;
  return null;
}

/** One-line owners table for prompts — «기술 막힘→TC · 배정→DSP · …» (delegated rows only · ≤ 260 chars). */
export function ownersPrimer(routing: DecisionRouting | null): string {
  if (!routing) return '';
  const seen = new Map<string, string[]>();
  for (const k of routing.kinds.values()) {
    if (k.tier !== 'delegated') continue;
    const short = k.means.split(/[·(—]/)[0]!.trim();
    seen.set(k.owner, [...(seen.get(k.owner) ?? []), short]);
  }
  const line = [...seen].map(([o, ms]) => `${ms.slice(0, 2).join('·')}→${o}`).join(' · ');
  return line.length > 260 ? `${line.slice(0, 259)}…` : line;
}

/**
 * Pure: split rows by the decision's owner — `routeOf(row)` names it (null / `fallback` = the fallback keeps it). Insertion order of
 * the first row per owner. Used by the steward HQ exception card (claim-for-failed → DSP · pregate-stuck → TRAIN-MANAGER …).
 */
export function groupByRoute<T>(rows: readonly T[], routeOf: (row: T) => string | null, fallback: string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const routed = routeOf(r); const to = routed && routed !== fallback ? routed : fallback;
    out.set(to, [...(out.get(to) ?? []), r]);
  }
  return out;
}
