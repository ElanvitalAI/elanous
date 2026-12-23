// kit/op-mandate/flow-audit — OP-ELAN-IDLE-HAND-AUDIT (0.4.22 P0 · 대표 12-21 01:5x «조율자가 알아서 스스로 · OP 책임은 OP 엘란»).
//
// S: 12-20 22:00–01:00 KST lands 12→3/h · ~25 idle hands · 18 DSP claims unanswered · #48653 (DSP) and #48666 (canary) sat merged
//    40 min+ and not installed. The OP organ's CEO tick picks ONE heal by severity; the KPI symptom ranks last, so nobody was ordered.
// C: three flow violations need their owner called on their own clock, once per streak, without a second mail every 15 min.
// A: a pure audit beside the one-heal pick, every tick, over facts the federation already keeps (fed kpi lands · the phase ledger
//    target · the landing auditor's top refusals · the worker census idle seats ⊕ DSP's claim ledger · merges missing from the HQ
//    install): streak (this organ's own ledger) → order (graphs/policies/op-flow-audit.yaml · deduped per streak ⊕ owner) → the
//    idle streak past escalate_min climbs to TC and plans OP's stand-in assign door once · a high-leverage merge missing past lag_min
//    → TC ⊕ rail.now once per merge. Doors run in flow-audit-live (kit/elan-organ/act-doors · no shadow mode).
// 세 얼굴: 관측 = <state>/elan/organs/op/flow-audit.jsonl (measures · red · orders · acts per tick) / 판단 근거 = op-flow-audit.yaml /
//   수복과 인계 = the order's owner (TC · DSP) ⊕ OP's own act doors (act ledger · undo file) · a failed post (rc ≠ 0) retries next tick.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const FLOW_AUDIT_PATH = join(import.meta.dir, '../../../graphs/policies/op-flow-audit.yaml');
const MIN = 60_000; // not-policy: unit conversion

export type FlowMeasure = 'lands' | 'idle';
export interface FlowClass { readonly paths: string; readonly subject?: string; readonly red_on: readonly FlowMeasure[] }
export interface FlowAuditPolicy {
  readonly ledger: string; readonly from: string; readonly due_min: number; readonly max_gap_min: number; readonly order_argv: readonly string[];
  readonly lands: { readonly floor: number; readonly sustain_min: number; readonly owner: string; readonly refusal_top: number; readonly order: string; readonly done: string };
  readonly idle: { readonly max: number; readonly sustain_min: number; readonly owner: string; readonly order: string; readonly escalate_min: number; readonly escalate_owner: string;
    readonly escalate_order: string; readonly done: string; readonly claim_hold_min: number; readonly fallback: { readonly door: string; readonly max_hands: number; readonly reason: string } };
  readonly install: { readonly lag_min: number; readonly window_h: number; readonly owner: string; readonly order: string; readonly done: string; readonly door: string; readonly classes: Readonly<Record<string, FlowClass>> };
}
export function loadFlowAudit(path = FLOW_AUDIT_PATH): FlowAuditPolicy {
  const p = parse(readFileSync(path, 'utf8')) as FlowAuditPolicy;
  const num = (v: unknown, k: string) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`op-flow-audit.yaml: ${k} must be a number ≥ 0`); };
  num(p.lands?.floor, 'lands.floor'); num(p.lands?.sustain_min, 'lands.sustain_min'); num(p.idle?.max, 'idle.max'); num(p.idle?.sustain_min, 'idle.sustain_min');
  num(p.idle?.escalate_min, 'idle.escalate_min'); num(p.install?.lag_min, 'install.lag_min'); num(p.max_gap_min, 'max_gap_min');
  if (!Array.isArray(p.order_argv) || !p.order_argv.length) throw new Error('op-flow-audit.yaml: order_argv');
  for (const [id, c] of Object.entries(p.install.classes ?? {})) { new RegExp(c.paths, 'u'); if (c.subject) new RegExp(c.subject, 'u'); if (!Array.isArray(c.red_on)) throw new Error(`op-flow-audit.yaml: install.classes.${id}.red_on`); }
  return p;
}

/** One merge on main that the HQ install does not contain (installed..main · first parent). */
export interface FlowMerge { readonly sha: string; readonly atMs: number; readonly subject: string; readonly paths: readonly string[] }
export interface FlowFacts {
  readonly landsPerHour: number | null;
  /** the phase ledger's land target in force (null = unread → the floor) */
  readonly phaseLandTarget: number | null;
  readonly refusalTop: readonly { readonly class: string; readonly count: number }[];
  /** idle assignable seats from the worker census, longest idle first (null = the census did not answer) */
  readonly idleSeats: readonly string[] | null;
  /** DSP claim ledger rows (steward/work-next.jsonl): a claimed / wip row = that seat holds work · null = the ledger is unread
   *  (idle is then unmeasured — never «nobody holds work») */
  readonly claims: readonly { readonly seat: string; readonly atMs: number; readonly outcome: string }[] | null;
  /** merges missing from the HQ install (null = unread) */
  readonly uninstalled: readonly FlowMerge[] | null;
}
export interface FlowOrder { readonly key: string; readonly to: string; readonly argv: readonly string[]; rc?: number | null; msgId?: number }
export interface FlowAct { readonly door: string; readonly items: readonly { readonly id: string; readonly why: string }[]; acted?: number; refused?: number }
export interface FlowRow {
  readonly at: string;
  readonly measures: { readonly lands: number | null; readonly target: number; readonly idle: number | null; readonly idleSeats: readonly string[]; readonly uninstalled: readonly string[] };
  readonly red: Readonly<Record<FlowMeasure, boolean>>;
  readonly since: Readonly<Partial<Record<FlowMeasure, string>>>;
  readonly orders: FlowOrder[];
  readonly acts: FlowAct[];
}

/** pure: the idle seats no DSP claim / wip row names inside claim_hold_min. */
export function idleHands(idleSeats: readonly string[], claims: NonNullable<FlowFacts['claims']>, nowMs: number, holdMin: number): string[] {
  const held = new Set(claims.filter(c => (c.outcome === 'claimed' || c.outcome === 'wip') && nowMs - c.atMs <= holdMin * MIN).map(c => c.seat.toUpperCase()));
  return idleSeats.filter(s => !held.has(s.toUpperCase()));
}

/** pure: the high-leverage class of a merge (paths or subject) · null = not high-leverage. */
export function mergeClass(m: FlowMerge, classes: FlowAuditPolicy['install']['classes']): string | null {
  for (const [id, c] of Object.entries(classes)) {
    const re = new RegExp(c.paths, 'u');
    if (m.paths.some(p => re.test(p)) || (c.subject && new RegExp(c.subject, 'u').test(m.subject))) return id;
  }
  return null;
}

/** pure: start of the current red streak of `k` (this tick red · walking back while rows stay red and no gap > maxGapMin). */
export function streakSince(prev: readonly FlowRow[], k: FlowMeasure, nowMs: number, maxGapMin: number): number {
  let since = nowMs;
  for (let i = prev.length - 1; i >= 0; i--) {
    const at = Date.parse(prev[i]!.at);
    if (!prev[i]!.red?.[k] || !Number.isFinite(at) || since - at > maxGapMin * MIN) break;
    since = at;
  }
  return since;
}

const fill = (t: string, v: Readonly<Record<string, string | number>>): string => t.replace(/\{(\w+)\}/gu, (m, k: string) => (k in v ? String(v[k]) : m));
/** an order of `key` to `to` already posted (rc 0) at or after `sinceMs` */
const posted = (prev: readonly FlowRow[], key: string, to: string, sinceMs: number): boolean =>
  prev.some(r => Date.parse(r.at) >= sinceMs && r.orders?.some(o => o.key === key && o.to === to && o.rc === 0));
const acted = (prev: readonly FlowRow[], door: string, id: string | null, sinceMs: number): boolean =>
  prev.some(r => Date.parse(r.at) >= sinceMs && r.acts?.some(a => a.door === door && (a.acted ?? 0) > 0 && (id === null || a.items.some(x => x.id === id))));

/** pure: one tick of the flow audit → the row (orders and acts planned · the live side runs their doors and fills rc / acted). */
export function flowAudit(o: { readonly facts: FlowFacts; readonly policy: FlowAuditPolicy; readonly prev: readonly FlowRow[]; readonly nowMs: number }): FlowRow {
  const { facts: f, policy: p, prev, nowMs } = o;
  const target = Math.max(p.lands.floor, f.phaseLandTarget ?? p.lands.floor);
  const idle = f.idleSeats === null || f.claims === null ? null : idleHands(f.idleSeats, f.claims, nowMs, p.idle.claim_hold_min);
  const red: Record<FlowMeasure, boolean> = { lands: f.landsPerHour !== null && f.landsPerHour < target, idle: idle !== null && idle.length > p.idle.max };
  const since: Partial<Record<FlowMeasure, string>> = {};
  const orders: FlowOrder[] = [];
  const acts: FlowAct[] = [];
  const order = (key: string, to: string, body: string, done: string) =>
    orders.push({ key, to, argv: p.order_argv.map(a => fill(a, { from: p.from, to, due_min: p.due_min, done, body })) });
  if (red.lands) {
    const s = streakSince(prev, 'lands', nowMs, p.max_gap_min); since.lands = new Date(s).toISOString();
    const mins = Math.floor((nowMs - s) / MIN);
    const top = f.refusalTop.slice(0, p.lands.refusal_top).map(t => `${t.class} ${t.count}`).join(' · ') || '미관측';
    if (mins >= p.lands.sustain_min && !posted(prev, 'lands', p.lands.owner, s))
      order('lands', p.lands.owner, fill(p.lands.order, { value: f.landsPerHour!, target, since_min: mins, top }), fill(p.lands.done, { target }));
  }
  if (red.idle) {
    const s = streakSince(prev, 'idle', nowMs, p.max_gap_min); since.idle = new Date(s).toISOString();
    const mins = Math.floor((nowMs - s) / MIN);
    const v = { value: idle!.length, max: p.idle.max, since_min: mins, seats: idle!.slice(0, 8).join(' · ') };
    if (mins >= p.idle.sustain_min && !posted(prev, 'idle', p.idle.owner, s)) order('idle', p.idle.owner, fill(p.idle.order, v), fill(p.idle.done, v));
    if (mins >= p.idle.escalate_min) {
      if (!posted(prev, 'idle-escalate', p.idle.escalate_owner, s)) order('idle-escalate', p.idle.escalate_owner, fill(p.idle.escalate_order, v), fill(p.idle.done, v));
      if (!acted(prev, p.idle.fallback.door, null, s))
        acts.push({ door: p.idle.fallback.door, items: idle!.slice(0, p.idle.fallback.max_hands).map(seat => ({ id: seat, why: `${p.idle.fallback.reason} · 쉬는 손 ${idle!.length} > ${p.idle.max} · ${mins}분` })) });
    }
  }
  // every high-leverage merge missing from the install past lag_min, whose stage KPI is red now: one TC order per merge (once) · rail.now
  // tracked apart from the order — a successful emit at or after a merge's time covers it (the rail installs main's tip); until one
  // covers the newest uncovered merge, every tick asks again (the act door's hourly cap ⊕ refusal memory bound the retries)
  const lagging = (f.uninstalled ?? []).flatMap(m => {
    const cls = mergeClass(m, p.install.classes);
    return cls && nowMs - m.atMs >= p.install.lag_min * MIN && p.install.classes[cls]!.red_on.some(k => red[k]) ? [{ m, cls }] : [];
  }).sort((a, b) => b.m.atMs - a.m.atMs);
  const vOf = (x: (typeof lagging)[number]) => ({ sha: x.m.sha.slice(0, 12), class: x.cls, since_min: Math.floor((nowMs - x.m.atMs) / MIN), subject: x.m.subject.slice(0, 120) });
  for (const x of lagging) if (!posted(prev, `install:${x.m.sha}`, p.install.owner, 0)) order(`install:${x.m.sha}`, p.install.owner, fill(p.install.order, vOf(x)), fill(p.install.done, vOf(x)));
  const uncovered = lagging.filter(x => !acted(prev, p.install.door, null, x.m.atMs));
  if (uncovered.length) { const v = vOf(uncovered[0]!); acts.push({ door: p.install.door, items: [{ id: uncovered[0]!.m.sha, why: `${v.class} 머지 ${v.sha} 미설치` /* no minutes or counts: the same request must read the same */ }] }); }
  return {
    at: new Date(nowMs).toISOString(),
    measures: { lands: f.landsPerHour, target, idle: idle?.length ?? null, idleSeats: idle ?? [], uninstalled: (f.uninstalled ?? []).map(m => m.sha) },
    red, since, orders, acts,
  };
}
