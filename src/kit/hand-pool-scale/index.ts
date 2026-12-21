// HAND-POOL-LEDGER-SCALE (0.3.40 P0 · 대표 11-29 12:1x «원장을 관리하여 누가 손 탭을 어떻게 쓰는지 지속 관리 · 부족하면 더 늘리기 ·
// 스케일 관리자 = 수호자») — the hand pool's usage ledger view, its KPIs and its standing scale rule. Pure (no IO).
//
// S: hands are one shared pool now (HAND-<nn> · #40821) and the federation has the pieces of a usage ledger — the work events
//    (claimed · blocked · pr-opened · done · #40809), the registry rows that follow the els tabs (#40817), the seat door with a
//    first-turn readback (#40819) and the return ritual (HAND-RELEASE-SANITIZE). Nobody folds them: who used which hand for how
//    long, how busy each hand is, and whether the pool is too small or too big are all unanswered; the burst grows hands only
//    while a burst runs.
// C: 12:1x fed snapshot — 7 of 7 WORKING TC hands had no claimed cell (three passed one cell GRAPH-EDGE around by mail). A usage
//    ledger that only counts claims says those hands are idle.
// Q: one view (`eln seat pool`) and one standing rule that reads only the existing ledger rows and opens / closes hands through
//    the existing burst door?
// A: ① sessions = the work events folded per hand (claimed → blocked | pr-opened | done | the ritual's released | the next
//    claim) with the usage fields (coordinator · runtime · model · cost · result) ② the usage table (per coordinator · per hand ·
//    waiting) ③ KPIs (utilization · ready per idle hand · first-turn failure rate) ④ anomalies (working without a cell ·
//    two hands on one cell) ⑤ the scale plan: ready ÷ idle above pressure_targets.ready_per_hand_default for sustain_up_min →
//    open `step` hands (max · day budget) · low use for low_util_window_min → close after the ritual's `released` row ·
//    a hand without a first turn → closed and quarantined. Numbers: graphs/policies/burst-actuators.yaml hand_pool.
//
// 세 얼굴: 관측 = `eln seat pool` usage table ⊕ KPI line ⊕ {stateRoot}/loop-agents/guardian/hand-pool.json · 판단 근거 = the
//          fed-state rows only (work · hand demand/opened/closed/first-turn-failed/released) ⊕ the YAML · 수복과 인계 = up/down
//          go through the burst seat door; an anomaly is one incident mail to the cell's coordinator (once per window).
import { workProgress } from '../stall-elan/zombie.js';
import type { Fact } from '../../fed-state/ledger.js';
import type { WorkEvent } from '../../fed-state/work-event.js';
import { sustainedOver } from '../stage-slots/index.js';

const MIN = 60_000;
const up = (s: string | undefined | null): string => (s ?? '').trim().toUpperCase();

// ── policy (graphs/policies/burst-actuators.yaml hand_pool ⊕ pressure_targets ⊕ lanes.hands) ────────────────────────────

export interface HandPoolScalePolicy {
  /** pressure_targets.ready_per_hand_default — ready cells one idle hand may face before the pool grows. */
  readonly readyPerHand: number;
  readonly sustainUpMin: number;
  readonly sampleMaxAgeMin: number;
  readonly step: number;
  readonly lowUtilWindowMin: number;
  readonly lowUtilMax: number;
  readonly minHands: number;
  readonly maxHands: number;
  readonly budgetUsdPerDay: number;
  readonly quarantineH: number;
  readonly workingWithoutCellMin: number;
  readonly incidentEveryMin: number;
  /** lanes.hands.readback_min — a hand opened this long ago with no first turn is closed and quarantined. */
  readonly readbackMin: number;
  /** HAND-BUDGET-PER-PROVIDER-COST — hand_pool.provider_usd_per_hand_hour: $/hand-hour per provider (subscription = 0 ·
   *  billed = its rate). A hand whose provider is unknown or not listed costs the lane rate (lanes.hands · the old single rate). */
  readonly providerUsdPerHandHour?: Readonly<Record<string, number>>;
}

/** Parse the policy document (the whole burst-actuators.yaml object). Missing / invalid values throw — no invented numbers. */
export function parseHandPoolScalePolicy(doc: unknown): HandPoolScalePolicy {
  const v = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
  const hp = v.hand_pool as Record<string, unknown> | undefined;
  const pt = v.pressure_targets as Record<string, unknown> | undefined;
  const hands = (v.lanes as Record<string, Record<string, unknown>> | undefined)?.hands;
  const num = (obj: Record<string, unknown> | undefined, key: string, path: string, min: number, max = Infinity): number => {
    const n = obj?.[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`burst-actuators policy: invalid ${path}`);
    return n;
  };
  const policy: HandPoolScalePolicy = {
    readyPerHand: num(pt, 'ready_per_hand_default', 'pressure_targets.ready_per_hand_default', 1),
    sustainUpMin: num(hp, 'sustain_up_min', 'hand_pool.sustain_up_min', 1),
    sampleMaxAgeMin: num(hp, 'sample_max_age_min', 'hand_pool.sample_max_age_min', 1),
    step: num(hp, 'step', 'hand_pool.step', 1),
    lowUtilWindowMin: num(hp, 'low_util_window_min', 'hand_pool.low_util_window_min', 1),
    lowUtilMax: num(hp, 'low_util_max', 'hand_pool.low_util_max', 0, 1),
    minHands: num(hp, 'min_hands', 'hand_pool.min_hands', 0),
    maxHands: num(hp, 'max_hands', 'hand_pool.max_hands', 1),
    budgetUsdPerDay: num(hp, 'budget_usd_per_day', 'hand_pool.budget_usd_per_day', 0),
    quarantineH: num(hp, 'quarantine_h', 'hand_pool.quarantine_h', 0),
    workingWithoutCellMin: num(hp, 'working_without_cell_min', 'hand_pool.working_without_cell_min', 1),
    incidentEveryMin: num(hp, 'incident_every_min', 'hand_pool.incident_every_min', 1),
    readbackMin: num(hands, 'readback_min', 'lanes.hands.readback_min', 1),
    providerUsdPerHandHour: providerRates(hp?.provider_usd_per_hand_hour),
  };
  if (policy.minHands > policy.maxHands) throw new Error('burst-actuators policy: hand_pool.min_hands above max_hands');
  if (policy.sampleMaxAgeMin > policy.sustainUpMin) throw new Error('burst-actuators policy: hand_pool.sample_max_age_min above sustain_up_min');
  return policy;
}

/** hand_pool.provider_usd_per_hand_hour — absent = {} (every hand at the lane rate) · a non-map or a bad rate throws. */
function providerRates(raw: unknown): Readonly<Record<string, number>> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('burst-actuators policy: invalid hand_pool.provider_usd_per_hand_hour');
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`burst-actuators policy: invalid hand_pool.provider_usd_per_hand_hour.${k}`);
    out[k.trim().toLowerCase()] = v;
  }
  return out;
}

/** $/hand-hour of one opened hand: its provider's rate when the policy lists it, else the lane rate (unknown provider ·
 *  an old row without one · a provider the table does not name — the conservative single rate, as before). */
export function handHourRate(o: Pick<OpenedHand, 'provider'>, laneRateUsd: number, rates: Readonly<Record<string, number>> = {}): number {
  const key = o.provider?.trim().toLowerCase();
  if (!key) return laneRateUsd;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(rates, k);
  // HAND-BUDGET-PROVIDER-ALIAS-MISCOUNT: `<provider>:<model>` (agy:claude-opus-5-5) prices at its provider's row.
  const head = key.includes(':') ? key.slice(0, key.indexOf(':')) : '';
  return has(key) ? rates[key]! : head && has(head) ? rates[head]! : laneRateUsd;
}

// ── the pool's own rows on the fed-state ledger (type hand) ─────────────────────────────────────────────────────────

/** hand rows this kit reads: opened / closed / first-turn-failed (the scale's door) · demand (DSP's signal) ·
 *  released (the return ritual · kit/hand-release — read only) · incident (one anomaly mail sent). */
export const POOL_ROW_STATES = ['opened', 'closed', 'first-turn-failed', 'demand', 'released', 'incident'] as const;
export type PoolRowState = typeof POOL_ROW_STATES[number];
export const HAND_POOL_SOURCE = 'hand-pool';

export interface DemandSample { readonly at: number; readonly ready: number; readonly idle: number; readonly hands: number }

const tsOf = (f: Pick<Fact, 'ts'>): number => Date.parse(f.ts);

/** DSP's demand rows (ready · idle · hands), oldest first. Rows without numbers are skipped. */
export function demandSamples(facts: readonly Fact[]): DemandSample[] {
  return facts.filter((f) => f.type === 'hand' && f.state === 'demand' && typeof f.ready === 'number' && typeof f.idle === 'number')
    .map((f) => ({ at: tsOf(f), ready: f.ready!, idle: f.idle!, hands: typeof f.hands === 'number' ? f.hands : 0 }))
    .filter((s) => Number.isFinite(s.at)).sort((a, b) => a.at - b.at);
}

/** Ready cells per idle hand (no idle hand = the ready count itself — one hand would face all of them). */
export const readyPerIdle = (s: Pick<DemandSample, 'ready' | 'idle'>): number => s.ready / Math.max(1, s.idle);

export interface OpenedHand { readonly seat: string; readonly pane: string; readonly at: number; readonly closedAt?: number; readonly firstTurnFailed?: boolean;
  /** HAND-BUDGET-PER-PROVIDER-COST — the provider the opener launched it on (opened row `provider`) · or the one its live pane's
   *  observed model names unambiguously (settleOpened) · absent = unknown → the lane rate. */
  readonly provider?: string }

/** Hands this scale opened (opened rows by source hand-pool) with their close / first-turn-failed rows. */
export function openedHands(facts: readonly Fact[]): OpenedHand[] {
  const out: Array<{ seat: string; pane: string; at: number; closedAt?: number; firstTurnFailed?: boolean; provider?: string }> = [];
  for (const f of facts) {
    if (f.type !== 'hand' || !f.seat || f.source !== HAND_POOL_SOURCE) continue;
    const seat = up(f.seat); const t = tsOf(f);
    if (f.state === 'opened') out.push({ seat, pane: f.ref ?? '', at: t, ...(typeof f.provider === 'string' && f.provider ? { provider: f.provider } : {}) });
    else if (f.state === 'closed' || f.state === 'first-turn-failed') {
      // HAND-POOL-FTF-BY-PANE (12-10 22:2x KST): one seat holds several opened panes (HAND-04 · 3 panes) — a row with a pane ref
      // closes THAT pane. Matching by seat alone hung every row on the newest pane, so the older two were re-checked and recorded
      // first-turn-failed again every tick (34 rows in 3 h) → the impl stage read 86 % losses and shrank its cap 8 → 1.
      const open = [...out].reverse().find((o) => o.seat === seat && o.closedAt === undefined && (!f.ref || !o.pane || o.pane === f.ref));
      if (!open) continue;
      if (f.state === 'first-turn-failed') open.firstTurnFailed = true;
      if (f.state === 'closed') open.closedAt = t;
    }
  }
  return out;
}

/** Seats quarantined now: a first-turn-failed row within quarantine_h. */
export function quarantinedSeats(facts: readonly Fact[], nowMs: number, policy: Pick<HandPoolScalePolicy, 'quarantineH'>): Set<string> {
  const since = nowMs - policy.quarantineH * 60 * MIN;
  const held = new Set<string>(), tabs = new Set<string>();
  for (const f of facts) {
    if (f.type !== 'hand' || !f.seat || !(tsOf(f) >= since)) continue;
    const seat = up(f.seat);
    if (f.kind === 'hand-tab' && f.source === 'GUARDIAN') {
      if (f.state === 'ready') tabs.delete(seat);
      if (f.state === 'quarantined') tabs.add(seat);
    } else if (f.state === 'first-turn-failed' || f.state === 'quarantined') held.add(seat);
  }
  return new Set([...held, ...tabs]);
}

/** The ritual's latest `released` row per seat (kit/hand-release writes it · this kit only reads it). */
export function releasedAt(facts: readonly Fact[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const f of facts) if (f.type === 'hand' && f.state === 'released' && f.seat) out.set(up(f.seat), Math.max(out.get(up(f.seat)) ?? 0, tsOf(f)));
  return out;
}

/** The last incident mail per key (rule|subject) — the once-per-window dedupe reads the ledger, no marker file. */
export function lastIncidentAt(facts: readonly Fact[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const f of facts) if (f.type === 'hand' && f.state === 'incident' && f.ref) out.set(f.ref, Math.max(out.get(f.ref) ?? 0, tsOf(f)));
  return out;
}

// ── sessions (the usage ledger · work events folded per hand) ────────────────────────────────────────────────────────

export interface UsageSession {
  readonly hand: string;
  readonly cell: string;
  /** The coordinator that lent the hand this cell (the cell owner at claim) · «?» when the row did not say. */
  readonly coordinator: string;
  readonly start: number;
  /** undefined = still open. */
  readonly end?: number;
  /** green · blocked · pr · released · switched (the hand claimed another cell) · undefined = open. */
  readonly result?: string;
  readonly runtime?: string;
  readonly model?: string;
  readonly costUsd?: number;
}

/** Fold work events (handUsageEvents) and the ritual's released rows into sessions per hand, in start order. */
export function usageSessions(events: readonly WorkEvent[], released: readonly Pick<Fact, 'ts' | 'seat' | 'cell' | 'state' | 'type'>[] = []): UsageSession[] {
  type Open = { hand: string; cell: string; coordinator: string; start: number; end?: number; result?: string; runtime?: string; model?: string; costUsd?: number };
  const all: Open[] = [];
  const openOf = new Map<string, Open>();
  const close = (o: Open, at: number, result: string, costUsd?: number) => { o.end = at; o.result = result; if (costUsd !== undefined) o.costUsd = costUsd; openOf.delete(o.hand); };
  const rows = [
    ...events.map((e) => ({ at: Date.parse(e.ts), kind: e.event as string, seat: up(e.seat), cell: e.cell, e })),
    ...released.filter((r) => r.type === 'hand' && r.state === 'released' && r.seat).map((r) => ({ at: Date.parse(r.ts), kind: 'released', seat: up(r.seat), cell: r.cell ?? '', e: null as WorkEvent | null })),
  ].filter((r) => Number.isFinite(r.at)).sort((a, b) => a.at - b.at);
  for (const r of rows) {
    const cur = openOf.get(r.seat);
    if (r.kind === 'claimed') {
      if (cur && cur.cell === r.cell) continue; // a repeated claim row of the same cell — the session goes on
      if (cur) close(cur, r.at, 'switched');
      const o: Open = { hand: r.seat, cell: r.cell, coordinator: up(r.e?.coordinator) || '?', start: r.at,
        ...(r.e?.runtime ? { runtime: r.e.runtime } : {}), ...(r.e?.model ? { model: r.e.model } : {}) };
      all.push(o); openOf.set(r.seat, o);
      continue;
    }
    if (!cur || (r.cell && cur.cell !== r.cell)) continue; // an end for a cell this hand does not hold now
    close(cur, r.at, r.kind === 'released' ? 'released' : r.e?.result ?? (r.kind === 'done' ? 'green' : r.kind === 'pr-opened' ? 'pr' : r.kind), r.e?.costUsd);
  }
  return all.map((o) => ({ ...o }));
}

// ── the usage table · KPIs · anomalies ───────────────────────────────────────────────────────────────────────────────

/** A live pool hand (src/seat/hand-pool.ts HandPoolEntry, the fields this kit reads). */
export interface PoolHand { readonly seat: string; readonly home: string; readonly state: 'idle' | 'working' | 'no-pane'; readonly cell?: string; readonly since?: number; readonly pane?: string;
  /** working: the coordinator whose claim put it on the cell (hand-pool.ts scope) — the incident's fallback addressee. */
  readonly scope?: string; readonly heartbeatAt?: number;
  /** The pane's OBSERVED model (els ls · seat/hand-pool.ts paneFacts) — settleOpened names a provider from it when the row has none. */
  readonly model?: string }

/**
 * A session the ledger left open (no end row) ends when the pool row says the hand moved on — the pool row is the live
 * truth of the cell a hand holds now (HAND-POOL-STALE-SESSION-MULTI-WRITER):
 *   · working another cell → «switched» at the pool's `since` — a switch the work events never saw must not leave the
 *     past cell held open in poolAnomalies (a false cell-multi-writer next to the hand that genuinely works that cell);
 *   · idle or without a pane → «stale» at the pool's `since` — without this an idle hand reads 100 % busy
 *     (live 12:3x: 9 idle hands at 100 %).
 */
export function settleSessions(sessions: readonly UsageSession[], pool: readonly PoolHand[]): UsageSession[] {
  const bySeat = new Map(pool.map((h) => [up(h.seat), h] as const));
  return sessions.map((s) => {
    if (s.end !== undefined) return s;
    const h = bySeat.get(s.hand);
    if (!h) return s;
    if (h.state === 'working') {
      if (h.cell && h.cell !== s.cell) return { ...s, end: Math.max(s.start, h.since ?? s.start), result: 'switched' };
      return s; // working the same cell (or an unknown one) — the session goes on
    }
    return { ...s, end: Math.max(s.start, h.since ?? s.start), result: 'stale' };
  });
}

export interface HandUsageRow {
  readonly hand: string; readonly state: string; readonly cell: string | null; readonly coordinator: string | null;
  readonly busyMin: number; readonly util: number; readonly sessions: number; readonly lastResult: string | null; readonly runtime: string | null; readonly model: string | null;
  readonly quarantined: boolean;
}
export interface CoordinatorUsageRow { readonly coordinator: string; readonly handMin: number; readonly hands: number; readonly sessions: number; readonly results: Readonly<Record<string, number>> }
export type PoolAnomalyRule = 'working-without-cell' | 'cell-multi-writer';
export interface PoolAnomaly { readonly rule: PoolAnomalyRule; readonly key: string; readonly to: string; readonly hands: readonly string[]; readonly cell: string | null; readonly why: string; readonly since?: number }
export interface PoolKpi {
  /** Mean busy share of the live hands over the window (0–1) · null = no live hand. */
  readonly utilization: number | null;
  /** The latest demand sample's ready ÷ max(1, idle) · null = no fresh sample. */
  readonly readyPerIdleHand: number | null;
  /** first-turn-failed ÷ opened by this scale in the window · null = nothing opened. */
  readonly firstTurnFailRate: number | null;
  readonly opened: number; readonly firstTurnFailed: number;
  readonly anomalies: number;
}
export interface PoolUsage {
  readonly at: string; readonly windowMin: number;
  readonly hands: readonly HandUsageRow[]; readonly coordinators: readonly CoordinatorUsageRow[];
  readonly waiting: { readonly ready: number | null; readonly idle: number; readonly working: number; readonly noPane: number; readonly sampleAgeMin: number | null };
  readonly kpi: PoolKpi; readonly anomalies: readonly PoolAnomaly[];
}

const overlapMin = (s: Pick<UsageSession, 'start' | 'end'>, lo: number, hi: number): number => Math.max(0, Math.min(s.end ?? hi, hi) - Math.max(s.start, lo)) / MIN;
const round2 = (n: number): number => Math.round(n * 100) / 100;

export function poolUsage(input: {
  now: number; windowMin: number; policy: Pick<HandPoolScalePolicy, 'workingWithoutCellMin' | 'sampleMaxAgeMin' | 'quarantineH'>;
  sessions: readonly UsageSession[]; pool: readonly PoolHand[]; progress?: ReadonlyMap<string, number>; samples: readonly DemandSample[]; opened: readonly OpenedHand[]; quarantined: ReadonlySet<string>;
}): PoolUsage {
  const lo = input.now - input.windowMin * MIN;
  const live = input.pool.filter((h) => h.state !== 'no-pane');
  const sessions = settleSessions(input.sessions, input.pool);
  const bySeat = new Map<string, UsageSession[]>();
  for (const s of sessions) bySeat.set(s.hand, [...(bySeat.get(s.hand) ?? []), s]);
  const handRows: HandUsageRow[] = input.pool.map((h) => {
    const seat = up(h.seat);
    const mine = bySeat.get(seat) ?? [];
    const inWin = mine.filter((s) => (s.end ?? input.now) > lo);
    const busy = inWin.reduce((n, s) => n + overlapMin(s, lo, input.now), 0);
    const open = mine.find((s) => s.end === undefined);
    const last = [...mine].reverse().find((s) => s.result);
    const latest = mine.at(-1);
    return { hand: seat, state: h.state, cell: h.cell ?? open?.cell ?? null, coordinator: (open && open.coordinator !== '?' ? open.coordinator : null) ?? (h.state === 'working' && h.scope ? up(h.scope) : open?.coordinator ?? null), busyMin: Math.round(busy),
      util: round2(Math.min(1, busy / input.windowMin)), sessions: inWin.length, lastResult: last?.result ?? null,
      runtime: latest?.runtime ?? null, model: latest?.model ?? null, quarantined: input.quarantined.has(seat) };
  }).sort((a, b) => b.util - a.util || a.hand.localeCompare(b.hand));
  const coord = new Map<string, { handMin: number; hands: Set<string>; sessions: number; results: Record<string, number> }>();
  for (const s of sessions) {
    if ((s.end ?? input.now) <= lo) continue;
    const row = coord.get(s.coordinator) ?? { handMin: 0, hands: new Set<string>(), sessions: 0, results: {} };
    row.handMin += overlapMin(s, lo, input.now); row.hands.add(s.hand); row.sessions++;
    const r = s.result ?? 'open'; row.results[r] = (row.results[r] ?? 0) + 1;
    coord.set(s.coordinator, row);
  }
  const coordinators = [...coord].map(([coordinator, r]) => ({ coordinator, handMin: Math.round(r.handMin), hands: r.hands.size, sessions: r.sessions, results: r.results }))
    .sort((a, b) => b.handMin - a.handMin || a.coordinator.localeCompare(b.coordinator));
  const latest = input.samples.at(-1);
  const sampleAgeMin = latest ? (input.now - latest.at) / MIN : null;
  const fresh = latest && sampleAgeMin !== null && sampleAgeMin <= input.policy.sampleMaxAgeMin ? latest : null;
  const anomalies = poolAnomalies({ now: input.now, ...(input.progress ? { progress: input.progress } : {}), policy: input.policy, pool: input.pool.filter(h => !input.quarantined.has(up(h.seat))), sessions });
  const openedWin = input.opened.filter((o) => o.at >= lo);
  const failed = openedWin.filter((o) => o.firstTurnFailed).length;
  const utils = handRows.filter((r) => r.state !== 'no-pane').map((r) => r.util);
  return {
    at: new Date(input.now).toISOString(), windowMin: input.windowMin, hands: handRows, coordinators,
    waiting: { ready: fresh ? fresh.ready : null, idle: live.filter((h) => h.state === 'idle').length, working: live.filter((h) => h.state === 'working').length,
      noPane: input.pool.length - live.length, sampleAgeMin: sampleAgeMin === null ? null : Math.round(sampleAgeMin) },
    kpi: { utilization: utils.length ? round2(utils.reduce((n, u) => n + u, 0) / utils.length) : null, readyPerIdleHand: fresh ? round2(readyPerIdle(fresh)) : null,
      firstTurnFailRate: openedWin.length ? round2(failed / openedWin.length) : null, opened: openedWin.length, firstTurnFailed: failed, anomalies: anomalies.length },
    anomalies,
  };
}

/**
 * The two usage anomalies (coordinator note 12:1x):
 *   working-without-cell — the pane is busy (WORKING …) with no claimed cell for working_without_cell_min: the usage ledger
 *     cannot say what the hand works on → its home coordinator.
 *   cell-multi-writer — two or more hands hold one cell (open sessions or the pool's cell) → the cell's coordinator.
 */
export function poolAnomalies(input: { now: number; policy: Pick<HandPoolScalePolicy, 'workingWithoutCellMin'>; pool: readonly PoolHand[]; sessions: readonly UsageSession[]; progress?: ReadonlyMap<string, number> }): PoolAnomaly[] {
  const out: PoolAnomaly[] = [];
  const sessions = settleSessions(input.sessions, input.pool);
  const openBySeat = new Map(sessions.filter((s) => s.end === undefined).map((s) => [s.hand, s] as const));
  for (const h of input.pool) {
    const seat = up(h.seat);
    if (h.state !== 'working' || h.cell || openBySeat.has(seat) || h.since === undefined) continue;
    const since = Math.max(h.since, h.heartbeatAt ?? h.since, input.progress?.get(seat) ?? h.since);
    const min = (input.now - since) / MIN;
    if (min < input.policy.workingWithoutCellMin) continue;
    // No cell = no cell owner: the coordinator of the hand's last session (who it was working for), else its home coordinator.
    const lastCoord = [...sessions].reverse().find((s) => s.hand === seat && s.coordinator !== '?')?.coordinator;
    out.push({ rule: 'working-without-cell', key: `working-without-cell|${seat}`, to: lastCoord ?? up(h.home), hands: [seat], cell: null, since,
      why: `${seat} ${h.pane ?? 'WORKING'} ${Math.round(min)}분 — 점유 칸 없음(eln work next 로 칸을 잡거나 인계 칸을 주인이 배정)` });
  }
  const holders = new Map<string, { hands: Set<string>; coordinator: string }>();
  const add = (cell: string, seat: string, coordinator: string) => { const g = holders.get(cell) ?? { hands: new Set<string>(), coordinator }; g.hands.add(seat); if (g.coordinator === '?' && coordinator !== '?') g.coordinator = coordinator; holders.set(cell, g); };
  for (const s of openBySeat.values()) add(s.cell, s.hand, s.coordinator);
  const known = (c: string | undefined): string | undefined => (c && c !== '?' ? c : undefined);
  for (const h of input.pool) if (h.state === 'working' && h.cell) add(h.cell, up(h.seat), known(openBySeat.get(up(h.seat))?.coordinator) ?? (h.scope ? up(h.scope) : '?'));
  const scopeOf = new Map(input.pool.filter((h) => h.scope).map((h) => [up(h.seat), up(h.scope)] as const));
  for (const [cell, g] of holders) {
    if (g.hands.size < 2) continue;
    const hands = [...g.hands].sort();
    // Rows written before the usage fields carry no coordinator: the scope a holder's claim put it in (hand-pool.ts) instead.
    if (g.coordinator === '?') g.coordinator = hands.map((h) => scopeOf.get(h)).find(Boolean) ?? '?';
    out.push({ rule: 'cell-multi-writer', key: `cell-multi-writer|${cell}`, to: g.coordinator, hands, cell,
      why: `${cell} 에 손 ${hands.length}(${hands.join(',')}) — writer 경합 · 한 손만 남기고 나머지는 eln work block / 재배정` });
  }
  return out;
}

// ── the scale plan ───────────────────────────────────────────────────────────────────────────────────────────────────

export type PoolScaleBlock = 'no-demand-signal' | 'not-sustained' | 'cooldown' | 'max' | 'impl-slots' | 'budget';
export interface PoolScalePlan {
  readonly up: number;
  /** close now (low use · the ritual's released row seen after their last session). */
  readonly close: readonly string[];
  /** low use but the ritual has not released them yet — closed on a later tick, never before. */
  readonly awaitingRelease: readonly string[];
  /** opened by this scale, readback_min passed, no first turn → close and quarantine. */
  readonly firstTurnCheck: readonly OpenedHand[];
  readonly quarantined: readonly string[];
  readonly blocked?: PoolScaleBlock;
  readonly spentTodayUsd: number;
  readonly why: string;
}

/** Hours open today of each hand this scale opened × its $/h (handHourRate: provider rate · else the lane rate) — the money
 *  the day budget counts. HAND-BUDGET-PER-PROVIDER-COST (대표 12-10 23:0x «$1200 = 실제 과금 예산 · 구독 손 = $0»). */
export function spentTodayUsd(opened: readonly OpenedHand[], nowMs: number, costPerHandHourUsd: number, rates: Readonly<Record<string, number>> = {}): number {
  const d = new Date(nowMs); const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return round2(opened.reduce((n, o) => n + Math.max(0, Math.min(o.closedAt ?? nowMs, nowMs) - Math.max(o.at, dayStart)) / 3_600_000 * handHourRate(o, costPerHandHourUsd, rates), 0));
}

export interface ImplOpenLimit {
  /** Fresh implementation slots limit openings per pool tick. A missing snapshot leaves the policy step in force. */
  readonly implCap?: number | null;
}

export function planPoolScale(input: ImplOpenLimit & {
  now: number; policy: HandPoolScalePolicy; costPerHandHourUsd: number;
  samples: readonly DemandSample[]; pool: readonly PoolHand[]; usage: Pick<PoolUsage, 'hands'>; sessions: readonly UsageSession[];
  opened: readonly OpenedHand[]; quarantined: ReadonlySet<string>; released: ReadonlyMap<string, number>;
}): PoolScalePlan {
  const p = input.policy; const now = input.now;
  const maxHands = p.maxHands;
  const live = input.pool.filter((h) => h.state !== 'no-pane');
  const rates = p.providerUsdPerHandHour ?? {};
  const spent = spentTodayUsd(input.opened, now, input.costPerHandHourUsd, rates);
  const quarantined = [...input.quarantined].sort();
  const firstTurnCheck = input.opened.filter((o) => o.closedAt === undefined && !o.firstTurnFailed && now - o.at >= p.readbackMin * MIN);
  const base = { close: [] as string[], awaitingRelease: [] as string[], firstTurnCheck, quarantined, spentTodayUsd: spent };
  const latest = input.samples.at(-1);
  if (!latest || now - latest.at > p.sampleMaxAgeMin * MIN) return { ...base, up: 0, blocked: 'no-demand-signal', why: `수요 신호 없음(dsp demand ${latest ? `${Math.round((now - latest.at) / MIN)}분 전` : '없음'} > ${p.sampleMaxAgeMin}분)` };
  const ratio = readyPerIdle(latest);
  // Sustained = the shared «every sample of the window over the target» fold (kit/stage-slots sustainedOver — a silent steward
  // breaks the run).
  const sustained = sustainedOver(input.samples, now, p.sustainUpMin, p.sampleMaxAgeMin, (s) => readyPerIdle(s) > p.readyPerHand);
  const head = `준비 ${latest.ready} ÷ 쉬는 손 ${latest.idle} = ${round2(ratio)} (목표 ${p.readyPerHand})`;
  if (ratio > p.readyPerHand) {
    if (!sustained) return { ...base, up: 0, blocked: 'not-sustained', why: `${head} — ${p.sustainUpMin}분 지속 전` };
    const lastUp = Math.max(0, ...input.opened.map((o) => o.at));
    if (now - lastUp < p.sustainUpMin * MIN) return { ...base, up: 0, blocked: 'cooldown', why: `${head} — 직전 늘림 ${Math.round((now - lastUp) / MIN)}분 전(${p.sustainUpMin}분에 한 걸음)` };
    const room = maxHands - live.length;
    if (room <= 0) return { ...base, up: 0, blocked: 'max', why: `${head} — Live hands ${live.length} reached the pool maximum of ${maxHands}` };
    const openLimit = typeof input.implCap === 'number' && Number.isFinite(input.implCap)
      ? Math.max(0, Math.floor(input.implCap)) : p.step;
    if (openLimit === 0) return { ...base, up: 0, blocked: 'impl-slots', why: `${head} — No implementation slots available for openings` };
    // Money — pace projection (HAND-BUDGET-PACE-PROJECTION · 대표 12-06 «날짜 배수 말고 창별 소진율»): the day's projected
    // spend = what this scale's hands cost so far + the current burn (its hands actually WORKING × $/h) to midnight ⊕ its
    // idle hands only until the low-use shrink closes them (low_util_window_min credited) · hands whose pane is gone (settleOpened) burn
    // nothing. Only the hand being opened is reserved to midnight. The day budget stays the hard cap: a burn spike (more
    // hands working) lifts the projection over it and the up stops (blocked budget · the pace alarm in the line).
    // Before: every open hand was reserved to midnight → 03:00 · $103 spent · 24 open → «예약 $864» froze a 9-working pool.
    const d = new Date(now); const hoursLeft = (new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - now) / 3_600_000;
    const unit = input.costPerHandHourUsd * hoursLeft;
    const bySeat = new Map(input.pool.map((h) => [up(h.seat), h] as const));
    const stillOpen = input.opened.filter((o) => o.closedAt === undefined);
    const workingHands = stillOpen.filter((o) => bySeat.get(o.seat)?.state === 'working');
    const idleHands = stillOpen.filter((o) => bySeat.get(o.seat)?.state === 'idle');
    const working = workingHands.length; const idle = idleHands.length;
    const idleH = Math.min(hoursLeft, p.lowUtilWindowMin / 60);
    // HAND-BUDGET-PER-PROVIDER-COST: each hand burns at its own provider rate (subscription 0) — the hand being opened stays at
    // the lane rate (its provider is the door's pick, unknown until it opens: conservative).
    const rate = (o: OpenedHand) => handHourRate(o, input.costPerHandHourUsd, rates);
    const burnPerH = workingHands.reduce((s, o) => s + rate(o), 0);
    const idleBurnPerH = idleHands.reduce((s, o) => s + rate(o), 0);
    const projected = round2(spent + burnPerH * hoursLeft + idleBurnPerH * idleH);
    const free = stillOpen.filter((o) => (bySeat.get(o.seat)?.state === 'working' || bySeat.get(o.seat)?.state === 'idle') && rate(o) === 0).length;
    const affordable = unit > 0 ? Math.floor((p.budgetUsdPerDay - projected) / unit + 1e-9) : Infinity;
    const n = Math.min(p.step, room, affordable, openLimit);
    const pace = `오늘 $${spent} · 소진 $${round2(burnPerH)}/h(일하는 손 ${working} · 쉬는 손 ${idle}은 ${round2(idleH)}h 뒤 축소${free ? ` · 구독 손 ${free} = $0` : ''}) → 자정 예상 $${projected}`;
    if (n <= 0) return { ...base, up: 0, blocked: 'budget', why: `${head} — 페이스 경보: ${pace} + 손 하나 $${round2(unit)} > 하루 예산 $${p.budgetUsdPerDay}` };
    const limit = n >= p.step ? ''
      : n === room ? ` (pool maximum ${maxHands})`
      : n === openLimit ? ` (${openLimit} implementation slots this tick)`
      : ` (daily budget $${p.budgetUsdPerDay})`;
    return { ...base, up: n, why: `${head} ${p.sustainUpMin}분 지속 → 손 +${n}${limit} · ${pace}` };
  }
  // Down: only when the demand is at or under the target, oldest-idle first, at most one step, never under min_hands.
  const util = new Map(input.usage.hands.map((r) => [r.hand, r] as const));
  const lastEnd = new Map<string, number>();
  for (const s of settleSessions(input.sessions, input.pool)) lastEnd.set(s.hand, Math.max(lastEnd.get(s.hand) ?? 0, s.end ?? now));
  const lowUse = live.filter((h) => h.state === 'idle' && !h.cell && h.since !== undefined && now - h.since >= p.lowUtilWindowMin * MIN && (util.get(up(h.seat))?.util ?? 0) <= p.lowUtilMax)
    .sort((a, b) => (a.since ?? 0) - (b.since ?? 0) || a.seat.localeCompare(b.seat));
  const room = Math.max(0, Math.min(p.step, live.length - p.minHands));
  const close: string[] = []; const awaiting: string[] = [];
  for (const h of lowUse) {
    if (close.length >= room) break;
    const seat = up(h.seat);
    const ended = lastEnd.get(seat);
    // The return ritual first, for every hand (Terra r1 #40827): a hand closes only after its `released` row
    // (kit/hand-release) — after its last session when it had one; a hand with no session in the ledger still needs one.
    const rel = input.released.get(seat);
    if (rel === undefined || (ended !== undefined && rel < ended)) { awaiting.push(seat); continue; }
    close.push(seat);
  }
  const why = close.length ? `${head} · 저가동 ${p.lowUtilWindowMin}분(≤ ${Math.round(p.lowUtilMax * 100)}%) → 닫음 ${close.join(',')}`
    : awaiting.length ? `${head} · 저가동 ${awaiting.join(',')} — 반납 의식(released) 대기` : `${head} — 그대로`;
  return { ...base, up: 0, close, awaitingRelease: awaiting, why };
}

// ── lines ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const pct = (n: number | null): string => (n === null ? '?' : `${Math.round(n * 100)}%`);

/** The KPI line (also the guardian's hand-pool.json `line`). */
export function poolKpiLine(u: Pick<PoolUsage, 'kpi' | 'waiting'>): string {
  const k = u.kpi;
  return `손 가동률 ${pct(k.utilization)} · 준비 칸/쉬는 손 ${k.readyPerIdleHand ?? '?'} (준비 ${u.waiting.ready ?? '?'} · 쉬는 손 ${u.waiting.idle}) · 첫 턴 실패율 ${pct(k.firstTurnFailRate)} (${k.firstTurnFailed}/${k.opened}) · 이상 ${k.anomalies}`;
}

const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] => {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  return [head, ...rows].map((cells) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join('  ').trimEnd());
};

/** `eln seat pool` usage section: per coordinator · per hand · waiting · KPI · anomalies. */
export function poolUsageLines(u: PoolUsage, plan?: Pick<PoolScalePlan, 'why' | 'blocked'> | null): string[] {
  const out: string[] = [`── 사용 원장 (최근 ${u.windowMin}분 · fed-state work events) ──`];
  out.push(...(u.coordinators.length ? table(['COORDINATOR', 'HAND-MIN', 'HANDS', 'SESSIONS', 'RESULTS'],
    u.coordinators.map((c) => [c.coordinator, String(c.handMin), String(c.hands), String(c.sessions), Object.entries(c.results).map(([k, v]) => `${k} ${v}`).join(' · ')])) : ['(이 창에 점유 사건 없음)']));
  // Registry rows with no pane and no session in the window are one count on the «대기» line, not table rows.
  out.push(...table(['HAND', 'STATE', 'UTIL', 'BUSY-MIN', 'CELL', 'COORD', 'LAST', 'RUNTIME', 'NOTE'],
    u.hands.filter((h) => h.state !== 'no-pane' || h.sessions > 0).map((h) => [h.hand, h.state, pct(h.util), String(h.busyMin), h.cell ?? '-', h.coordinator ?? '-', h.lastResult ?? '-', h.runtime ?? '?',
      [h.quarantined ? 'quarantined' : '', ...u.anomalies.filter((a) => a.hands.includes(h.hand)).map((a) => a.rule)].filter(Boolean).join(' · ')])));
  out.push(`대기: 준비 칸 ${u.waiting.ready ?? '?'}${u.waiting.sampleAgeMin !== null ? ` (수요 신호 ${u.waiting.sampleAgeMin}분 전)` : ' (수요 신호 없음)'} · 쉬는 손 ${u.waiting.idle} · 일하는 손 ${u.waiting.working} · 탭 없음 ${u.waiting.noPane}`);
  out.push(`KPI: ${poolKpiLine(u)}`);
  for (const a of u.anomalies) out.push(`⚠ ${a.rule} → ${a.to}: ${a.why}`);
  if (plan) out.push(`스케일(수호자): ${plan.why}${plan.blocked ? ` [${plan.blocked}]` : ''}`);
  return out;
}

// ── one tick, pure (the live measure and the sims run this same fold) ─────────────────────────────────────────────────

// ── budget carry-over (HAND-POOL-BUDGET-CARRYOVER · 11-29 13:5x) ───────────────────────────────────────────────────────────

/**
 * The scale's own hand rows (source hand-pool: opened · first-turn-failed · closed) from before the read window for every hand
 * still open at its start — so a hand opened yesterday and still running is charged today's hours, and counted in the
 * rest-of-day reservation. Pure: `all` = the whole ledger (readFacts parses every line anyway).
 */
export function carryOpenHands(all: readonly Fact[], sinceMs: number): Fact[] {
  const before = all.filter((f) => f.type === 'hand' && f.source === HAND_POOL_SOURCE && f.seat && tsOf(f) < sinceMs);
  const open = new Set(openedHands(before).filter((o) => o.closedAt === undefined).map((o) => o.seat));
  return before.filter((f) => open.has(up(f.seat)) && (f.state === 'opened' || f.state === 'first-turn-failed'));
}

/**
 * Opened rows with no closed row whose hand the pool no longer sees live (closed by hand · pane gone): closed at the pool's
 * `since` (no-pane row) or at the open time when the pool does not list the seat — a pane closed outside this scale never
 * charges the day budget forever.
 */
export function settleOpened(opened: readonly OpenedHand[], pool: readonly PoolHand[], providerOfModel?: (model: string) => string | undefined): OpenedHand[] {
  const bySeat = new Map(pool.map((h) => [up(h.seat), h] as const));
  return opened.map((o) => {
    if (o.closedAt !== undefined) return o;
    const h = bySeat.get(o.seat);
    if (h && h.state !== 'no-pane') {
      // HAND-BUDGET-PER-PROVIDER-COST — a row without a provider (opened before the door recorded one) takes the provider its
      // live pane's observed model names, when that name is unambiguous (providerOfModel · catalog routes) · else unknown.
      if (o.provider || !h.model || !providerOfModel) return o;
      let provider: string | undefined;
      try { provider = providerOfModel(h.model); } catch { provider = undefined; }
      return provider ? { ...o, provider } : o;
    }
    return { ...o, closedAt: Math.max(o.at, h?.since ?? o.at) };
  });
}

export interface PoolTick extends ImplOpenLimit { readonly usage: PoolUsage; readonly plan: PoolScalePlan; readonly facts: readonly Fact[]; readonly policy: HandPoolScalePolicy }

/** Fold the ledger rows and the pool into usage ⊕ plan — the live measure and the sims run this same fold. `events` =
 *  handUsageEvents(facts) (passed in: fed-state owns that fold). */
export function tickFrom(input: ImplOpenLimit & { now: number; windowMin?: number; policy: HandPoolScalePolicy; costPerHandHourUsd: number; facts: readonly Fact[]; events: readonly WorkEvent[]; pool: readonly PoolHand[];
  /** The provider an observed pane model names unambiguously (live: the LLM catalog) — for rows opened without one. */
  providerOfModel?: (model: string) => string | undefined }): PoolTick {
  const { now, policy, facts, pool } = input;
  const sessions = usageSessions(input.events, facts);
  const opened = settleOpened(openedHands(facts), pool, input.providerOfModel);
  const quarantined = quarantinedSeats(facts, now, policy);
  const samples = demandSamples(facts);
  const usage = poolUsage({ now, windowMin: input.windowMin ?? policy.lowUtilWindowMin, policy, sessions, pool, progress: workProgress(facts), samples, opened, quarantined });
  const plan = planPoolScale({ now, policy, costPerHandHourUsd: input.costPerHandHourUsd, samples, pool, usage, sessions, opened, quarantined, released: releasedAt(facts), ...(input.implCap !== undefined ? { implCap: input.implCap } : {}) });
  return { usage, plan, facts, policy, ...(input.implCap !== undefined ? { implCap: input.implCap } : {}) };
}
