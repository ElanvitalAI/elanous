// OP-TURN-STATE-FIRST (0.3.40 P0 · CEO 11-29 20:3x «기억, 맥락, 시스템 구조를 줘서 스스로 돌아가게» · 20:4x «스스로 돌아가는
// 시스템이 중요 · 시스템이 스스로 처리 먼저»).
// S: five overview tools (op world · fed snapshot · fed analyze · fed kpi · pulse next) each print their own numbers.
//    The OP turn reads mail first and ranks «the biggest blocker» anew every turn. Two in three overview runs disagree
//    (OP-CONTEXT-AUDIT §3: lands 4/3/2 · idle hands 3/3/5 in one four-minute window).
// C: a blocker that already has a prescription (the block clock · the throughput controller's machine levers · the
//    waiting-party cases) still reaches OP as prose, and nothing measures how many blockers closed without a hand.
// Q: from one saved snapshot, which ONE blocker leads, who owns it, does a door already handle it, and when do we look again?
// A: `rankTopBlocker` is pure. It takes candidates from the fed snapshot (anomaly rules · open blocks), the hour's
//    throughput verdict and the handler results of the same run. It ranks them with the weights in
//    graphs/policies/op-world.yaml `top_blocker` (weight first, count breaks ties). If the leading kind names a handler
//    that has a result in the recheck window, the route is AUTO until the episode exceeds its grace period.
//    Otherwise the line names the accountable owner or the next rung. Unowned kinds surface as owner gaps.
//    The episode ledger measures the share of closures handled entirely by the system.
import { parse as parseYaml } from 'yaml';
import type { LiaisonMap } from '../liaison/index.js';
import { accountableOf } from '../liaison/rnr.js';
import { MINUTE_MS } from '../kpi/index.js';

export type TopRoute = 'auto' | 'owner' | 'op' | 'none';

export interface TopKindPolicy {
  readonly weight: number;
  readonly owner?: string;
  readonly handler: string | null;
  readonly stage?: string;
  readonly ladder?: readonly string[];
  readonly assignWithinMin?: number;
}
export interface TopBlockerPolicy {
  /** Minutes until the line's «re-check» time. */
  readonly recheckMin: number;
  /** An episode still open at this age reaches the last rung of its prescription. */
  readonly autoGraceMin: number;
  /** A throughput verdict older than this is not a candidate. */
  readonly throughputFreshMin: number;
  /** The saved snapshot older than this is flagged stale on the line. */
  readonly snapshotStaleMin: number;
  readonly kpiWindowH: number;
  readonly ledgerKeep: number;
  readonly kinds: Readonly<Record<string, TopKindPolicy>>;
  /** false = the policy file could not be read: nothing routes AUTO. */
  readonly readable: boolean;
}

/** One possible blocker. `result` = what its handler did in this run (null = the handler did nothing / was not run). */
export interface BlockerCandidate {
  readonly kind: string;
  readonly count: number;
  readonly signal: string;
  readonly ids: readonly string[];
  readonly result?: string | null;
}

export interface TopBlocker {
  readonly at: string;
  readonly kind: string;
  readonly count: number;
  readonly signal: string;
  readonly ids: readonly string[];
  readonly owner: string;
  readonly route: TopRoute;
  readonly handler: string | null;
  readonly result: string | null;
  /** Why a candidate needs an accountable owner to act. */
  readonly why: string | null;
  readonly recheckAt: string;
  readonly since: string;
  /** Route per candidate kind (the KPI ledger row). */
  readonly routes: Readonly<Record<string, TopRoute>>;
  readonly candidates: number;
}

export interface TopLedgerRow { readonly at: string; readonly top: string; readonly route: TopRoute; readonly routes: Readonly<Record<string, TopRoute>> }

export interface TopBlockerKpi { readonly windowH: number; readonly closed: number; readonly closedAuto: number; readonly ratio: number | null }

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const unreadable = (): TopBlockerPolicy => ({ recheckMin: Number.NaN, autoGraceMin: 0, throughputFreshMin: Number.POSITIVE_INFINITY,
  snapshotStaleMin: Number.POSITIVE_INFINITY, kpiWindowH: Number.NaN, ledgerKeep: Number.POSITIVE_INFINITY, kinds: {}, readable: false });

/** Parse the `top_blocker` section of graphs/policies/op-world.yaml. Unreadable → nothing AUTO, every kind ranks equal. */
export function parseTopBlockerPolicy(text: string): TopBlockerPolicy {
  try {
    const doc = parseYaml(text) as { top_blocker?: Record<string, unknown> } | null;
    const t = doc?.top_blocker;
    if (!t || typeof t !== 'object') return unreadable();
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
    const kinds: Record<string, TopKindPolicy> = {};
    for (const [k, v] of Object.entries((t.kinds ?? {}) as Record<string, unknown>)) {
      const o = (v ?? {}) as Record<string, unknown>;
      const weight = num(o.weight);
      if (weight === null) continue;
      const string = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
      const owner = string(o.owner);
      const stage = string(o.stage);
      const ladder = Array.isArray(o.ladder) ? o.ladder.flatMap(value => string(value) ?? []) : [];
      const assignWithinMin = num(o.assign_within_min);
      kinds[k] = { weight, handler: string(o.handler) ?? null,
        ...(owner ? { owner } : {}), ...(stage ? { stage } : {}),
        ...(ladder.length ? { ladder } : {}), ...(assignWithinMin !== null ? { assignWithinMin } : {}) };
    }
    const need = [num(t.recheck_min), num(t.auto_grace_min), num(t.throughput_fresh_min), num(t.snapshot_stale_min), num(t.kpi_window_h), num(t.ledger_keep)];
    if (need.some(x => x === null) || !Object.keys(kinds).length) return unreadable();
    const [recheckMin, autoGraceMin, throughputFreshMin, snapshotStaleMin, kpiWindowH, ledgerKeep] = need as number[];
    return { recheckMin: recheckMin!, autoGraceMin: autoGraceMin!, throughputFreshMin: throughputFreshMin!, snapshotStaleMin: snapshotStaleMin!, kpiWindowH: kpiWindowH!, ledgerKeep: ledgerKeep!, kinds, readable: true };
  } catch { return unreadable(); }
}

// ── rank ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const one = (s: string, max: number) => { const t = s.replace(/\s+/gu, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

/** When the trailing run of ledger rows had `kind` as a candidate, the earliest such row's time (null = new now). */
export function episodeStart(rows: readonly TopLedgerRow[], kind: string): string | null {
  let since: string | null = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!(kind in rows[i]!.routes)) break;
    since = rows[i]!.at;
  }
  return since;
}

function stageOwnerOf(kind: string, stage: string | undefined, map: LiaisonMap | null): string | undefined {
  if (!map) return undefined;
  const kpi = kind.replaceAll('-', '_');
  const domain = stage ?? map.kpiTree.stages.find(s => s.kpi === kpi)?.stage ?? kind;
  return map.rnr.domains.get(domain)?.kind === 'stage' ? accountableOf(map.rnr, domain) ?? undefined : undefined;
}

function routeOf(c: BlockerCandidate, p: TopBlockerPolicy, rows: readonly TopLedgerRow[], nowMs: number, map: LiaisonMap | null):
  Pick<TopBlocker, 'route' | 'owner' | 'why' | 'handler' | 'since'> {
  const k = Object.hasOwn(p.kinds, c.kind) ? p.kinds[c.kind] : undefined;
  const handler = k?.handler ?? null;
  const since = episodeStart(rows, c.kind) ?? new Date(nowMs).toISOString();
  const owner = k?.owner ?? stageOwnerOf(c.kind, k?.stage, map);
  const handoff = (to: string, why: string, op = k?.owner === 'OP'): Pick<TopBlocker, 'route' | 'owner' | 'why' | 'handler' | 'since'> =>
    ({ owner: to, route: op && to === 'OP' ? 'op' : 'owner', why, handler, since });
  if (!owner) return handoff('ORG-SENSOR', `owner-gap ${c.kind}`);
  if (!p.readable) return handoff(owner, 'top_blocker policy unreadable');
  if (!handler) return handoff(owner, 'no prescription');
  const ageMin = (nowMs - Date.parse(since)) / MINUTE_MS;
  const ladder = k?.ladder;
  if (ageMin >= p.autoGraceMin) {
    const final = ladder?.at(-1);
    const why = `prescription ${handler} has not closed it in ${Math.round(ageMin)}m (grace ${p.autoGraceMin}m)`;
    return handoff(final ?? 'OP', final && final !== 'OP' ? `${why} · report outcome to OP` : why, true);
  }
  if (c.result) return { route: 'auto', owner, why: null, handler, since };
  const due = k?.assignWithinMin;
  if (due !== undefined && ageMin >= due && ladder?.[1]) {
    return handoff(ladder[1], `prescription ${handler} produced no result within ${due}m`);
  }
  return handoff(owner, `prescription ${handler} produced no result this run${due === undefined ? '' : ` · assign within ${due}m of onset`}`);
}

/** Pure: candidates → ONE top blocker (weight · then count · then kind name). No candidate → route «none». */
export function rankTopBlocker(cands: readonly BlockerCandidate[], p: TopBlockerPolicy, rows: readonly TopLedgerRow[], now: Date, map: LiaisonMap | null = null): TopBlocker {
  const nowMs = now.getTime();
  const live = cands.filter(c => c.count > 0);
  const weight = (c: BlockerCandidate) => p.kinds[c.kind]?.weight ?? 0;
  const sorted = [...live].sort((a, b) => weight(b) - weight(a) || b.count - a.count || a.kind.localeCompare(b.kind));
  const recheckAt = new Date(nowMs + (Number.isFinite(p.recheckMin) ? p.recheckMin : 0) * MINUTE_MS).toISOString();
  const routes: Record<string, TopRoute> = {};
  const routed = sorted.map(c => ({ c, r: routeOf(c, p, rows, nowMs, map) }));
  for (const { c, r } of routed) routes[c.kind] = r.route;
  const top = routed[0];
  if (!top) return { at: now.toISOString(), kind: 'none', count: 0, signal: 'no ranked blocker in this snapshot', ids: [], owner: '-', route: 'none', handler: null, result: null, why: null, recheckAt, since: now.toISOString(), routes, candidates: 0 };
  const { c, r } = top;
  return { at: now.toISOString(), kind: c.kind, count: c.count, signal: c.signal, ids: c.ids.slice(0, 6), owner: r.owner,
    route: r.route, handler: r.handler, result: c.result ?? null, why: r.why, recheckAt, since: r.since, routes, candidates: sorted.length };
}

// ── render ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const hm = (iso: string, tzOffsetMin: number) => {
  const d = new Date(Date.parse(iso) + tzOffsetMin * MINUTE_MS);
  return Number.isFinite(d.getTime()) ? `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` : '?';
};

/** The one line every overview tool prints first (same snapshot → same line). */
export function topBlockerLine(t: TopBlocker, tzOffsetMin: number): string {
  if (t.route === 'none') return `🎯 Top blocker: none — ${t.signal} (snapshot ${hm(t.at, tzOffsetMin)}) · re-check ${hm(t.recheckAt, tzOffsetMin)}`;
  const ids = t.ids.length ? ` · ids ${t.ids.join(' ')}` : '';
  const head = `🎯 Top blocker: ${t.kind} ×${t.count} — ${one(t.signal, 160)}${ids} · owner ${t.owner} · since ${hm(t.since, tzOffsetMin)} · re-check ${hm(t.recheckAt, tzOffsetMin)}`;
  if (t.route === 'auto') return `${head} · AUTO ${t.handler}: ${one(t.result ?? '', 120)} — handled by the system, no OP action`;
  if (t.route === 'op' && t.owner === 'OP') return `${head} · ${t.why ?? 'no prescription'} → make this the FIRST action of this turn (before mail)`;
  return `${head} · ${t.why ?? 'no prescription'} → ${t.owner}`;
}

/** Pure KPI: closed blocker episodes in the window, and how many closed with every row AUTO (no OP · no human). */
export function topBlockerKpi(rows: readonly TopLedgerRow[], now: Date, windowH: number): TopBlockerKpi {
  const startMs = now.getTime() - windowH * 3_600_000;
  const open = new Map<string, boolean>(); // kind → all rows AUTO so far
  let closed = 0; let closedAuto = 0;
  for (const row of rows) {
    for (const [kind, allAuto] of [...open]) {
      if (kind in row.routes) continue;
      open.delete(kind);
      if (Date.parse(row.at) >= startMs) { closed++; if (allAuto) closedAuto++; }
    }
    for (const [kind, route] of Object.entries(row.routes)) open.set(kind, (open.get(kind) ?? true) && route === 'auto');
  }
  return { windowH, closed, closedAuto, ratio: closed ? closedAuto / closed : null };
}

export function topBlockerKpiLine(k: TopBlockerKpi): string {
  return `   blockers closed without OP (${k.windowH}h): ${k.closedAuto}/${k.closed}${k.ratio === null ? '' : ` (${Math.round(k.ratio * 100)}%)`} — the system's own share; it should rise`;
}

export const ledgerRowOf = (t: TopBlocker): TopLedgerRow => ({ at: t.at, top: t.kind, route: t.route, routes: t.routes });

// ── candidates from the one snapshot ────────────────────────────────────────────────────────────────────────────────

/** The hour's throughput verdict as the pulse recorded it (loops/throughput-controller.jsonl verdict row). */
export interface ThroughputVerdictRow {
  readonly at: string;
  readonly verdict: string;
  readonly lever?: string;
  readonly signal?: string;
  readonly actor?: string;
  readonly owner?: string;
  /** Machine actions of that run: cards sent now · already in flight (sent in the last 6 h) · failed. */
  readonly sent?: number;
  readonly inflight?: number;
  readonly failed?: number;
}

export interface FedCandidateInput {
  readonly anomalies: ReadonlyArray<{ readonly rule: string; readonly seat?: string; readonly why: string }>;
  readonly openBlocks: { readonly total: number; readonly byOn: Readonly<Record<string, number>>; readonly line: string } | null;
  readonly throughput: ThroughputVerdictRow | null;
  /** Handler results of this run, by handler name (`block-clock` · `waiting-cases` · `throughput:<kind>`). */
  readonly results: Readonly<Record<string, string | null>>;
}

/** The throughput handler's result for its binding kind: only cards actually sent or still in flight count (a «would»
 *  row is never a result — CEO 11-29 D-07 «그림자 금지»). */
export function throughputResults(row: ThroughputVerdictRow | null, now: Date, freshMin: number): Record<string, string | null> {
  if (!row || row.verdict === 'on-target' || !(now.getTime() - Date.parse(row.at) <= freshMin * MINUTE_MS)) return {};
  const sent = row.sent ?? 0; const inflight = row.inflight ?? 0;
  const acted = row.actor === 'machine' && sent + inflight > 0;
  return { [`throughput:${row.verdict}`]: acted ? `${row.lever ?? row.verdict} sent ${sent} · in flight ${inflight}${row.failed ? ` · failed ${row.failed}` : ''} (pulse ${row.at.slice(11, 16)}Z)` : null };
}

/** Pure: snapshot anomalies (grouped by rule) ⊕ open blocks ⊕ the fresh throughput verdict → candidates (result = its
 *  handler's result in `results`). */
export function fedCandidates(x: FedCandidateInput, p: TopBlockerPolicy, now: Date): BlockerCandidate[] {
  const results = { ...throughputResults(x.throughput, now, p.throughputFreshMin), ...x.results };
  const res = (kind: string) => { const h = p.kinds[kind]?.handler; return h ? results[h] ?? null : null; };
  const out: BlockerCandidate[] = [];
  const byRule = new Map<string, { seats: string[]; whys: string[] }>();
  for (const a of x.anomalies) {
    const g = byRule.get(a.rule) ?? { seats: [], whys: [] };
    if (a.seat && !g.seats.includes(a.seat)) g.seats.push(a.seat);
    g.whys.push(a.why);
    byRule.set(a.rule, g);
  }
  for (const [rule, g] of byRule) out.push({ kind: rule, count: g.whys.length, signal: g.whys[0]!, ids: g.seats, result: res(rule) });
  if (x.openBlocks && x.openBlocks.total > 0) {
    const on = Object.entries(x.openBlocks.byOn).sort((a, b) => b[1] - a[1]).map(([s]) => s);
    out.push({ kind: 'open-blocks', count: x.openBlocks.total, signal: x.openBlocks.line, ids: on, result: res('open-blocks') });
  }
  const t = x.throughput;
  if (t && t.verdict !== 'on-target' && now.getTime() - Date.parse(t.at) <= p.throughputFreshMin * MINUTE_MS && !byRule.has(t.verdict)) {
    out.push({ kind: t.verdict, count: 1, signal: `${t.signal ?? t.verdict}${t.lever ? ` → ${t.lever}` : ''}`, ids: [], result: res(t.verdict) });
  }
  return out;
}

// ── JUDGE-QUEUE-HANDLER-RESULT (12-07 P0) ──────────────────────────────────────────────────────────────────────────
// S: judge-queue named the handler «throughput:green-judge», which only has a result when greens/h are under target — with greens
//    15/h ≥ 10 the queue (21 · median wait 12h29m) read «prescription produced no result» every run and climbed to OP as prose.
// A: the judge-queue prescription is the judge butler's own tick (it owns the queue: signs · desk sim/E4 runs · review requests).
//    Its last-tick.json (fresh) is the result; a tick that moved nothing on the queue = no result (OP), as before.

/** The judge butler's last tick as the handler result (null = stale, unreadable, or nothing moved on the queue). */
export function judgeButlerResult(tick: unknown, now: Date, freshMin: number): string | null {
  if (!tick || typeof tick !== 'object') return null;
  const t = tick as Record<string, unknown>;
  const at = typeof t.at === 'string' ? Date.parse(t.at) : Number.NaN;
  if (!Number.isFinite(at) || now.getTime() - at > freshMin * MINUTE_MS) return null;
  const len = (x: unknown) => (Array.isArray(x) ? x.length : 0);
  const num = (o: unknown, k: string) => { const v = o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : 0; return typeof v === 'number' && Number.isFinite(v) ? v : 0; };
  const signed = len(t.signed); const submitted = num(t.desk, 'submitted'); const e4 = num(t.e4, 'tried'); const escalated = len(t.escalated);
  if (signed + submitted + e4 + escalated === 0) return null;
  return `judge butler tick ${new Date(at).toISOString().slice(11, 16)}Z · signed ${signed} · desk runs ${submitted} · E4 ${e4} · escalated ${escalated}`;
}
