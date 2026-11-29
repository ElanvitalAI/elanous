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
//    that has a result in this run, the route is AUTO. The line then carries only that result, and OP does nothing. If
//    the kind has no handler, or the handler produced nothing, or the auto episode outlived `auto_grace_min`, the route
//    is OP. The line then tells the turn to act on it first, before mail. The episode ledger
//    (<fed-state>/top-blocker.jsonl) feeds the KPI «blockers closed without OP» (`topBlockerKpi`).
// Faces: observe = the line (rank · ids · owner · re-check) on all five tools from one latest.json · judge = the policy
//    weights and handler names (YAML) · heal = the handler acts first; OP gets only what no prescription covers or what the
//    prescription failed to close.
import { parse as parseYaml } from 'yaml';
import { MINUTE_MS } from '../kpi/index.js';

export type TopRoute = 'auto' | 'op' | 'none';

export interface TopKindPolicy { readonly weight: number; readonly owner: string; readonly handler: string | null }
export interface TopBlockerPolicy {
  /** Minutes until the line's «re-check» time. */
  readonly recheckMin: number;
  /** An AUTO episode older than this climbs to OP (the prescription did not close it). */
  readonly autoGraceMin: number;
  /** A throughput verdict older than this is not a candidate. */
  readonly throughputFreshMin: number;
  /** The saved snapshot older than this is flagged stale on the line. */
  readonly snapshotStaleMin: number;
  readonly kpiWindowH: number;
  readonly ledgerKeep: number;
  readonly kinds: Readonly<Record<string, TopKindPolicy>>;
  /** false = the policy file could not be read: nothing routes AUTO (every candidate goes to OP). */
  readonly readable: boolean;
}

/** One possible blocker. `result` = what its handler did in this run (null = the handler did nothing / was not run). */
export interface BlockerCandidate {
  readonly kind: string;
  readonly count: number;
  readonly signal: string;
  readonly ids: readonly string[];
  readonly owner?: string;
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
  /** Why the route is OP (no prescription · no result · grace passed). */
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
      kinds[k] = { weight, owner: typeof o.owner === 'string' && o.owner.trim() ? o.owner.trim() : 'OP', handler: typeof o.handler === 'string' && o.handler.trim() ? o.handler.trim() : null };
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

function routeOf(c: BlockerCandidate, p: TopBlockerPolicy, rows: readonly TopLedgerRow[], nowMs: number): { route: TopRoute; why: string | null; handler: string | null; since: string } {
  const k = p.kinds[c.kind];
  const handler = k?.handler ?? null;
  const since = episodeStart(rows, c.kind) ?? new Date(nowMs).toISOString();
  if (!p.readable) return { route: 'op', why: 'policy unreadable (graphs/policies/op-world.yaml top_blocker)', handler, since };
  if (!handler) return { route: 'op', why: 'no prescription in policy', handler, since };
  if (!c.result) return { route: 'op', why: `prescription ${handler} produced no result this run`, handler, since };
  // Grace counts from the episode start: a prescription that has not closed its blocker in auto_grace_min hands it to OP,
  // and the episode stays on OP until it closes (no flip back to AUTO on the next run).
  const ageMin = (nowMs - Date.parse(since)) / MINUTE_MS;
  if (ageMin >= p.autoGraceMin) return { route: 'op', why: `prescription ${handler} has not closed it in ${Math.round(ageMin)}m (grace ${p.autoGraceMin}m)`, handler, since };
  return { route: 'auto', why: null, handler, since };
}

/** Pure: candidates → ONE top blocker (weight · then count · then kind name). No candidate → route «none». */
export function rankTopBlocker(cands: readonly BlockerCandidate[], p: TopBlockerPolicy, rows: readonly TopLedgerRow[], now: Date): TopBlocker {
  const nowMs = now.getTime();
  const live = cands.filter(c => c.count > 0 && (!p.readable || c.kind in p.kinds));
  const weight = (c: BlockerCandidate) => p.kinds[c.kind]?.weight ?? 0;
  const sorted = [...live].sort((a, b) => weight(b) - weight(a) || b.count - a.count || a.kind.localeCompare(b.kind));
  const recheckAt = new Date(nowMs + (Number.isFinite(p.recheckMin) ? p.recheckMin : 0) * MINUTE_MS).toISOString();
  const routes: Record<string, TopRoute> = {};
  const routed = sorted.map(c => ({ c, r: routeOf(c, p, rows, nowMs) }));
  for (const { c, r } of routed) routes[c.kind] = r.route;
  const top = routed[0];
  if (!top) return { at: now.toISOString(), kind: 'none', count: 0, signal: 'no ranked blocker in this snapshot', ids: [], owner: '-', route: 'none', handler: null, result: null, why: null, recheckAt, since: now.toISOString(), routes, candidates: 0 };
  const { c, r } = top;
  return { at: now.toISOString(), kind: c.kind, count: c.count, signal: c.signal, ids: c.ids.slice(0, 6), owner: c.owner ?? p.kinds[c.kind]?.owner ?? 'OP',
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
  return `${head} · OP: ${t.why ?? 'no prescription'} → make this the FIRST action of this turn (before mail)`;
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
    out.push({ kind: t.verdict, count: 1, signal: `${t.signal ?? t.verdict}${t.lever ? ` → ${t.lever}` : ''}`, ids: [], ...(t.owner ? { owner: t.owner } : {}), result: res(t.verdict) });
  }
  return out;
}
