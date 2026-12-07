// FED-OBSERVE — `eln fed snapshot` (대표 11-26 23:3x «특정 턴 동안 관찰하는 도구 … 정식으로 만들어 주세요»).
//
// S: the night of 11-26 Claude OP watched the federation with a shell script (seat-state/OP/tools/fed-observe-1126.sh) that
//    scraped pane screens (`els read`) for «Queue N», «Could not process» and «HH:MM에 점검» — a regex missed «23:27에 …
//    점검합니다», and the answer lived only in Claude OP's terminal.
// C: every fact it scraped already has a structured home: els panes (state · build · unread mail), the eln session store
//    (turns), the log store (errors · Cap refusals · queue holds), the msg store (unacked · ✋), fed-state (blocks · KPIs),
//    the cell-block ledger, the commitment ledger, the land-graph ledger, the trigger registry and the release checklist.
// Q: what one call answers «what is the federation doing, and what is abnormal» from those facts — for a person, for OP's
//    pulse and for the board?
// A: this file is the PURE half: `buildFedSnapshot(sources)` folds fail-open source readings (null = not measured, never 0)
//    into one snapshot; `detectAnomalies` applies named rules with one-line whys; the formatters print a table and a capped
//    anomaly block. The I/O half is snapshot-live.ts; the CLI saves every snapshot (rotating) under the fed-state dir.
//
// 세 얼굴: 관측 = the snapshot itself (+ `unmeasured` names every source that could not be read) · 판단 근거 = each anomaly
// carries its rule id and the facts behind it · 수복과 인계 = the anomaly block rides OP's pulse digest (≤1.5k chars).

import { countIdleHands, LAND_SOURCE, type KpiHand } from './kpi-definitions.js';
import { detectWaitingOnMissing, WAITING_MISSING_RULE, type WaitIn, type WaitingFinding } from '../fed-state/waiting-missing.js';
import type { MailAddressBook } from '../kit/mail-door/addresses.js';
import { openBlocksLine, type OpenBlockCounts } from '../fed-state/block-clock.js';
import { blockedSeatsLine, blockedSeatsSummary } from '../els/seat-status.js';
import { summarizeStuckHands, type RemotePaneStatus, type StuckHandsSummary } from '../kit/hand-stuck/detect.js';

export type SeatRole = 'coordinator' | 'hand' | 'loop' | 'other';
export type TurnOutcome = 'did' | 'reply' | 'no-op' | 'failed' | 'running' | 'unknown' | 'tick';

export interface PaneIn {
  readonly seat: string;
  readonly workspace?: string;
  readonly kind?: string;
  /** SEAT-STATE-ENUM state (WORKING · IDLE · EXITED …) and since (epoch ms). */
  readonly status?: { readonly state?: string; readonly since?: number; readonly reason?: string; readonly detail?: string; readonly source?: string };
  readonly build?: { readonly sha?: string; readonly age?: string; readonly stamp?: string; readonly desired?: string };
  readonly stalled?: boolean;
  readonly unreadMail?: { readonly count?: number; readonly oldestCreatedAt?: string | null };
  readonly reach?: string;
  readonly sessionId?: string | null;
  /** The workspace says this seat is its coordinator. */
  readonly coordinator?: boolean;
  /** HND-ONE-SPACE: the host the pane runs on (a column, never a space). */
  readonly host?: string;
}

export interface PoolIn { readonly seat: string; readonly home: string; readonly state: 'idle' | 'working' | 'no-pane'; readonly cell?: string; readonly since?: number }
export interface TurnIn { readonly seat: string; readonly at: string | null; readonly outcome: TurnOutcome; readonly why?: string }
/** A log row already attributed to a seat. `kind`: fatal = the turn was lost (Could not process · over-budget · request
 *  too large · agent failed) · cap = a turn the gate refused (reason Cap) · error = any other error-level row. */
export interface ErrorIn { readonly seat: string; readonly at: string; readonly kind: 'fatal' | 'cap' | 'error'; readonly what: string }
export interface QueueIn { readonly seat: string; readonly held: number }
export interface MailIn { readonly seat: string; readonly unacked: number; readonly oldestAt: string | null }
export interface HandRaiseIn { readonly id: number; readonly from: string; readonly to: string; readonly blockedSeat: string; readonly reason: string; readonly waitedMs: number }
/** A cell a hand could not continue: open block rows ⊕ recent `work:block` facts. `on` = the seat it waits on. */
export interface BlockIn { readonly by: string; readonly on: string | null; readonly cell: string; readonly reason: string; readonly at: string }

/** One HOLD ledger row (src/hold-ledger) as the snapshot needs it. */
export type HoldLedgerIn = import('../hold-ledger/hold-ledger.js').Hold;

export interface FedSources {
  readonly now: Date;
  /** HOLD-AS-LEDGER-OBJECT: the HOLD ledger (null/absent = unreadable → hold-freeze falls back to the HOLD words of block reasons). */
  readonly holdLedger?: readonly HoldLedgerIn[] | null;
  readonly installedSha: string | null;
  readonly panes: readonly PaneIn[] | null;
  readonly pool: readonly PoolIn[] | null;
  /** HND-ONE-SPACE (대표 12-02): seat-roles.yaml hands.home_workspace — every pool hand's space (HND), whichever host its pane runs on. */
  readonly handsHome?: string | null;
  readonly turns: readonly TurnIn[] | null;
  readonly errors: readonly ErrorIn[] | null;
  readonly queues: readonly QueueIn[] | null;
  readonly mail: readonly MailIn[] | null;
  readonly hands: readonly HandRaiseIn[] | null;
  readonly blocks: readonly BlockIn[] | null;
  readonly landingFreeze: { readonly reason: string; readonly by: string; readonly until: string | null } | null;
  readonly landHolds: readonly { readonly pr: string; readonly reason: string; readonly by: string }[] | null;
  readonly commitments: { readonly seat: string; readonly open: number; readonly overdue: number; readonly action: number } | null;
  readonly land: { readonly lastAt: string | null; readonly landedToday: number; readonly pending: number; readonly mode: string } | null;
  readonly judge: { readonly queue: number; readonly medianWaitMin: number | null } | null;
  readonly loops: { readonly windowMin: number; readonly ok: number; readonly goalNotMet: number; readonly failed: number; readonly stale: number; readonly memoSkipped?: number; readonly running: number; readonly failing: readonly string[] } | null;
  readonly release: { readonly version: string; readonly green: number; readonly yellow: number; readonly total: number } | null;
  readonly kpi: { readonly landedPerHour: number | null; readonly opInboundPerHour: number; readonly idleWithWork: readonly string[] | null } | null;
  /** WORLD-REGISTRY one-liner from the lease ledger (absent/null = unread). */
  readonly world?: FedWorld | null;
  /** FEATURE-OVERLAP-MAP: open cases of the feature-overlap ledger — strong pairs being serialized · features handed off as
   *  abandoned (absent = not read · null = unreadable). */
  readonly overlap?: { readonly strong: number; readonly abandon: number } | null;
  /** ALLOCATION-BUDGET one line («예산: codex 68% · openrouter $893 (오늘 $12/$50) · 상위 소비 …») — absent/null = unmeasured. */
  readonly budget?: string | null;
  /** MAIL-DEAD-ADDRESS-GUARD ② — unanswered requests to addresses nobody answers (waiter → party) · absent/null = unread. */
  readonly waits?: readonly WaitIn[] | null;
  /** The address book (kit/mail-door) the waiting rule reads · absent/null = seat states only. */
  readonly addressBook?: MailAddressBook | null;
  /** WORK-BLOCK-CLOCK ③ — open `work block` rows on every board by awaited seat · absent/null = unread. */
  readonly openBlocks?: OpenBlockCounts | null;
  /** LOOP-TAB-PARITY ② — the loop agents as seat rows (src/loop-agent/v3/loop-view.ts loopElsRows · the one membership reader)
   *  · absent = not read (old callers · tests) · null = unreadable (named in unmeasured). */
  readonly loopAgents?: readonly LoopAgentIn[] | null;
  /** STUCK-HAND-DETECTION — remote host panel probe results (including explicit `unknown` + `unknownReason` on failure). */
  readonly remotePanes?: readonly RemotePaneStatus[] | null;
  readonly unmeasured: readonly string[];
}

/** One loop agent as the snapshot reads it: membership (space · L0) · liveness · last tick · unread · its latest action. */
export interface LoopAgentIn {
  readonly agent: string;
  readonly address: string;
  readonly space: string;
  readonly l0: string;
  readonly level: string;
  /** loop-view liveness: alive · stalled («멈춤» past its own cadence) · never (no tick) · off (level off). */
  readonly state: 'alive' | 'stalled' | 'never' | 'off';
  readonly lastTickAt: string | null;
  /** Unread mail to its address (and old addresses) · null = unknown. */
  readonly unread: number | null;
  readonly oldestUnreadAt?: string | null;
  /** The latest action in one line (journal case · else the last tick's acted/KPI line) · null = none recorded. */
  readonly action: string | null;
  /** WAIT-TARGET-ANSWERS — voice turns folded / answered inside the waiting policy window (absent = not read). */
  readonly voice?: { readonly folded: number; readonly answered: number } | null;
}

/** WORLD-REGISTRY digest as the snapshot carries it (src/resource-ledger/world-summary.ts). */
export interface FedWorld { readonly line: string; readonly stale: boolean; readonly zombie: number; readonly unregistered: number; readonly noOwner: number }

export interface SeatRow {
  readonly seat: string;
  readonly role: SeatRole;
  /** HND-ONE-SPACE (대표 12-02): the seat's space — a pool hand's is the pool home (HND) whichever host its pane runs on. */
  readonly workspace: string | null;
  /** HND-ONE-SPACE: the host its pane runs on (null = no pane · unknown). */
  readonly host?: string | null;
  readonly pane: string;
  readonly since: string | null;
  readonly build: { readonly sha: string | null; readonly age: string | null; readonly desired: string | null };
  readonly stalled: boolean;
  readonly queue: number | null;
  readonly lastTurn: TurnIn | null;
  readonly errors: { readonly fatal: number; readonly cap: number; readonly other: number; readonly last: string | null; readonly lastFatal: string | null } | null;
  readonly mail: { readonly unacked: number; readonly oldestAgeMin: number | null } | null;
  readonly hand: { readonly state: string; readonly cell: string | null; readonly holding: boolean } | null;
  readonly session: string | null;
  /** LOOP-TAB-PARITY ② — present on a loop agent's row (its own row, or merged into a pane row of the same address). */
  readonly loop?: { readonly agent: string; readonly space: string; readonly l0: string; readonly level: string; readonly state: LoopAgentIn['state']; readonly lastTickAgeMin: number | null; readonly action: string | null;
    readonly voice?: { readonly folded: number; readonly answered: number } | null };
}

export interface Anomaly { readonly rule: string; readonly seat?: string; readonly severity: 'red' | 'yellow'; readonly why: string }

export interface FedSnapshot {
  readonly at: string;
  /** FED-SNAPSHOT-SINGLE-FLIGHT — light or advanced (`--advanced` refreshes judge and pool enrichment). Absent = before the split. */
  readonly mode?: 'light' | 'advanced';
  /** light: age (min) of the advanced judge and pool enrichment · null = none fresh (those fields unmeasured). */
  readonly advancedAgeMin?: number | null;
  readonly installedSha: string | null;
  readonly seats: readonly SeatRow[];
  readonly totals: { readonly seats: number; readonly hands: { readonly idle: number; readonly holding: number; readonly working: number; readonly noPane: number } | null;
    /** LOOP-TAB-PARITY ② — loop agents read (absent = not read · null = unreadable). Not counted in `seats`. */
    readonly loopAgents?: number | null };
  readonly handsRaised: readonly HandRaiseIn[] | null;
  readonly holds: { readonly landingFreeze: FedSources['landingFreeze']; readonly landHolds: FedSources['landHolds']; readonly blockedOn: readonly BlockedOnGroup[] | null; readonly ledger?: { readonly active: number; readonly ids: readonly string[] } | null };
  readonly commitments: FedSources['commitments'];
  readonly land: FedSources['land'];
  readonly judge: FedSources['judge'];
  readonly loops: FedSources['loops'];
  readonly release: FedSources['release'];
  readonly kpi: FedSources['kpi'];
  readonly world?: FedWorld | null;
  readonly overlap?: FedSources['overlap'];
  readonly budget?: string | null;
  /** MAIL-DEAD-ADDRESS-GUARD ② — a seat waits on a party that cannot answer (✋ · block · request). */
  readonly waitingMissing?: readonly WaitingFinding[];
  /** WORK-BLOCK-CLOCK ③ — cells an open block keeps off the pool, by awaited seat (every board). */
  readonly openBlocks?: OpenBlockCounts | null;
  /** HAND-RAISE-SEMANTICS ④ — «⏸ 막힌 자리 N — ✋ 사람 a · ⏳ 대기 b (owner n …) · 최장 seat age» (same reading as the els marks). */
  readonly blockedSeats?: string;
  /** STUCK-HAND-DETECTION — deduplicated stuck-hand count, waiting owners, and max wait age in minutes. */
  readonly stuckHands?: StuckHandsSummary;
  /** STUCK-HAND-DETECTION — remote panel states with explicit `idle` / `blocked` / `unknown` (+ reason). */
  readonly remotePanes?: readonly RemotePaneStatus[];
  readonly anomalies: readonly Anomaly[];
  readonly unmeasured: readonly string[];
  /** OP-TURN-STATE-FIRST — the one ranked blocker of this run (kit/top-blocker) · absent = not ranked (unsaved run · test). */
  readonly top?: import('../kit/top-blocker/index.js').TopBlocker | null;
  readonly topKpi?: import('../kit/top-blocker/index.js').TopBlockerKpi | null;
}

// ── thresholds (each one named; a rule that fires names its threshold in the why) ───────────────────────────────────
// 출처: OPS-RULES ✋ ladder — a ✋ that waits an hour has outlived every rung (lead 15m · OP 30m · CEO card).
export const HAND_UNANSWERED_MIN = 60;
// 출처: 11-26 21:xx TC HOLD froze 5 hands — three hands on one seat is no longer one cell's question.
export const HOLD_FREEZE_HANDS = 3;
// 출처: 11-26 22:45 1 039 overdue mail-reply follow-ups blew the digest; the digest cap (#40313) shows 5 per section.
export const COMMITMENTS_OVERDUE_MAX = 20;
export const MAIL_BACKLOG_COUNT = 20;
export const MAIL_OLDEST_MIN = 60;
export const CAP_REFUSALS_MAX = 3;
export const LAND_STALE_MIN = 60;
export const JUDGE_QUEUE_MAX = 5;
export const JUDGE_WAIT_MIN = 60;
/** Errors and blocks older than this do not count (the snapshot is «now»). */
export const RECENT_WINDOW_MIN = 60;
export const ANOMALY_MAX_CHARS = 1_500;

const up = (s: string | null | undefined): string => (s ?? '').trim().toUpperCase();
const ageMin = (iso: string | null | undefined, now: Date): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.round((now.getTime() - t) / 60_000)) : null;
};
export const humanAge = (min: number | null): string => {
  if (min === null) return '?';
  if (min < 60) return `${min}m`;
  if (min < 48 * 60) return `${Math.floor(min / 60)}h${min % 60 ? `${min % 60}m` : ''}`;
  return `${Math.floor(min / 1440)}d`;
};
const one = (s: string, max: number): string => { const t = s.replace(/\s+/gu, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const HOLD_WORDS = /\bHOLD\b|\bban(?:ned)?\b|freeze|frozen|동결|금지|보류/iu;

/** Role from facts only: the workspace's coordinator seat, a loop tab, a hand in the pool, else other. */
export function roleOf(pane: Pick<PaneIn, 'seat' | 'coordinator'> | null, seat: string, poolSeats: ReadonlySet<string>): SeatRole {
  if (seat.startsWith('↻') || /^loops?\b/iu.test(seat)) return 'loop';
  if (pane?.coordinator || seat === 'OP') return 'coordinator';
  if (poolSeats.has(seat)) return 'hand';
  return 'other';
}

/** `hold` = a registered ledger HOLD covers these hands (or, with no ledger, the reason reads as a HOLD) · `holdIds` = the
 *  covering ledger HOLDs · `unregistered` = the reasons read as a HOLD but no active ledger HOLD of that seat covers them. */
export interface BlockedOnGroup { readonly on: string; readonly hands: readonly string[]; readonly hold: boolean; readonly sample: string; readonly holdIds?: readonly string[]; readonly unregistered?: boolean }

/** Blocks grouped by the awaited seat: which hands wait on whom, and whether a HOLD freezes them. With a readable HOLD ledger
 *  only registered HOLDs freeze (scope ∩ cell); HOLD words without a registered HOLD mark the group `unregistered`. */
export function blockedOn(blocks: readonly BlockIn[], now: Date, ledger?: readonly HoldLedgerIn[] | null): BlockedOnGroup[] {
  const words = blockedOnWords(blocks, now);
  if (!ledger) return words;
  const { frozenBy } = require('../hold-ledger/hold-ledger.js') as typeof import('../hold-ledger/hold-ledger.js');
  const { frozen } = frozenBy(ledger, blocks.map(b => ({ by: b.by, on: b.on, cell: b.cell, reason: b.reason, at: b.at })), now, RECENT_WINDOW_MIN * 60_000);
  // per awaited seat, three separate counts: hands a registered HOLD covers · hands whose block reads as a HOLD with no
  // registered HOLD covering them (unregistered — never hidden by a registered one) · other blocks.
  const recent = blocks.filter(b => { const a = ageMin(b.at, now); return a !== null && a <= RECENT_WINDOW_MIN; });
  const latest = new Map<string, BlockIn>();
  for (const b of recent) { const k = up(b.by); const p = latest.get(k); if (!p || Date.parse(p.at) <= Date.parse(b.at)) latest.set(k, b); }
  const out: BlockedOnGroup[] = [];
  for (const g of words) {
    const rows = frozen.filter(r => r.hold.owner === g.on);
    const registered = new Set(rows.flatMap(r => r.hands));
    const rest = g.hands.filter(h => !registered.has(h));
    const holdish = rest.filter(h => { const b = latest.get(h); return !!b && HOLD_WORDS.test(b.reason); });
    const other = rest.filter(h => !holdish.includes(h));
    if (registered.size) out.push({ on: g.on, hands: [...registered].sort(), hold: true, holdIds: rows.map(r => r.hold.id),
      sample: `${rows[0]!.hold.id} (${rows[0]!.hold.cells.join(',')} · until ${rows[0]!.hold.expiresAt.slice(11, 16)}Z): ${rows[0]!.hold.reason}` });
    if (holdish.length) out.push({ on: g.on, hands: holdish, hold: false, unregistered: true, sample: (() => { const b = latest.get(holdish[0]!)!; return `${b.cell}: ${b.reason}`; })() });
    if (other.length) out.push({ on: g.on, hands: other, hold: false, sample: (() => { const b = latest.get(other[0]!); return b ? `${b.cell}: ${b.reason}` : g.sample; })() });
  }
  return out.sort((a, b) => b.hands.length - a.hands.length || a.on.localeCompare(b.on));
}

function blockedOnWords(blocks: readonly BlockIn[], now: Date): BlockedOnGroup[] {
  const recent = blocks.filter(b => { const a = ageMin(b.at, now); return a !== null && a <= RECENT_WINDOW_MIN; });
  const groups = new Map<string, { hands: Set<string>; hold: boolean; sample: string; at: number }>();
  for (const b of recent) {
    const on = up(b.on) || '?';
    const g = groups.get(on) ?? { hands: new Set<string>(), hold: false, sample: '', at: 0 };
    g.hands.add(up(b.by));
    if (HOLD_WORDS.test(b.reason)) g.hold = true;
    const t = Date.parse(b.at);
    if (t >= g.at) { g.at = t; g.sample = `${b.cell}: ${b.reason}`; }
    groups.set(on, g);
  }
  return [...groups].map(([on, g]) => ({ on, hands: [...g.hands].sort(), hold: g.hold, sample: g.sample }))
    .sort((a, b) => b.hands.length - a.hands.length || a.on.localeCompare(b.on));
}

/** loop-view liveness → the PANE column word (a loop agent has no pane; its tick is its pulse). */
const LOOP_PANE: Readonly<Record<LoopAgentIn['state'], string>> = { alive: 'LIVE', stalled: 'STALE', never: 'NEVER', off: 'OFF' };
export const LOOP_ACTION_MAX = 120; // not-policy: a display bound (one action line on a seat row)

/** Merge the loop agents into the seat rows in place: a row of the same address gains `loop` (its pane facts stay · mail
 *  filled only when it had none) · otherwise a new role=loop row. Returns how many rows were added. */
function mergeLoopAgents(rows: SeatRow[], loops: readonly LoopAgentIn[] | null, now: Date): number {
  let added = 0;
  for (const l of loops ?? []) {
    const seat = up(l.address);
    if (!seat) continue;
    const action = l.action ? one(l.action, LOOP_ACTION_MAX) : null;
    const loop = { agent: l.agent, space: l.space, l0: up(l.l0), level: l.level, state: l.state, lastTickAgeMin: ageMin(l.lastTickAt, now), action, ...(l.voice ? { voice: l.voice } : {}) };
    const mail = l.unread === null ? null : { unacked: l.unread, oldestAgeMin: l.unread > 0 ? ageMin(l.oldestUnreadAt ?? null, now) : null };
    const at = rows.findIndex(r => r.seat === seat);
    if (at >= 0) { const r = rows[at]!; rows[at] = { ...r, loop, ...(r.mail ? {} : { mail }) }; continue; }
    rows.push({ seat, role: 'loop', workspace: l.space || null, pane: LOOP_PANE[l.state], since: l.lastTickAt,
      build: { sha: null, age: null, desired: null }, stalled: false, queue: null,
      lastTurn: { seat, at: l.lastTickAt, outcome: 'tick', ...(action ? { why: action } : {}) },
      errors: null, mail, hand: null, session: null, loop });
    added++;
  }
  return added;
}

/** Pure: fold the source readings into one snapshot (anomalies included). */
export function buildFedSnapshot(src: FedSources): FedSnapshot {
  const now = src.now;
  const poolBySeat = new Map((src.pool ?? []).map(p => [up(p.seat), p] as const));
  const paneBySeat = new Map<string, PaneIn>();
  for (const p of src.panes ?? []) if (!paneBySeat.has(up(p.seat))) paneBySeat.set(up(p.seat), p);
  const seats = [...new Set([...paneBySeat.keys(), ...poolBySeat.keys()])].filter(Boolean);
  const recent = (iso: string) => { const a = ageMin(iso, now); return a !== null && a <= RECENT_WINDOW_MIN; };
  const errorsBySeat = new Map<string, ErrorIn[]>();
  for (const e of src.errors ?? []) if (recent(e.at)) errorsBySeat.set(up(e.seat), [...(errorsBySeat.get(up(e.seat)) ?? []), e]);
  const turnBySeat = new Map((src.turns ?? []).map(t => [up(t.seat), t] as const));
  const queueBySeat = new Map((src.queues ?? []).map(q => [up(q.seat), q.held] as const));
  const mailBySeat = new Map((src.mail ?? []).map(m => [up(m.seat), m] as const));
  // A hand is «holding» when it is idle and its latest recent work fact was a block — work exists but it may not move.
  const lastBlockBy = new Map<string, BlockIn>();
  for (const b of src.blocks ?? []) if (recent(b.at)) { const prev = lastBlockBy.get(up(b.by)); if (!prev || Date.parse(prev.at) <= Date.parse(b.at)) lastBlockBy.set(up(b.by), b); }
  const poolSeats = new Set(poolBySeat.keys());

  const rows: SeatRow[] = seats.map((seat) => {
    const pane = paneBySeat.get(seat) ?? null;
    const pool = poolBySeat.get(seat) ?? null;
    const errs = errorsBySeat.get(seat) ?? [];
    const newest = errs.slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const lastErr = newest[0]; const lastFatal = newest.find(e => e.kind === 'fatal');
    // The pane's own unread counter (what its bell counts) first; the msg store for seats without a pane.
    const mail = (pane?.unreadMail && typeof pane.unreadMail.count === 'number'
      ? { seat, unacked: pane.unreadMail.count, oldestAt: pane.unreadMail.oldestCreatedAt ?? null } : null) ?? mailBySeat.get(seat) ?? null;
    const paneState = pane ? (pane.status?.state ?? 'UNKNOWN') : 'NO-PANE';
    const holding = !!pool && pool.state === 'idle' && lastBlockBy.has(seat);
    return {
      seat, role: roleOf(pane, seat, poolSeats), workspace: (pool && src.handsHome ? src.handsHome : null) ?? pane?.workspace ?? pool?.home ?? null, host: pane?.host ?? null,
      pane: paneState, since: pane?.status?.since ? new Date(pane.status.since).toISOString() : null,
      build: { sha: pane?.build?.sha ?? null, age: pane?.build?.age ?? null, desired: pane?.build?.desired ?? null }, stalled: pane?.stalled === true,
      queue: src.queues ? (queueBySeat.get(seat) ?? 0) : null,
      lastTurn: turnBySeat.get(seat) ?? null,
      errors: src.errors ? { fatal: errs.filter(e => e.kind === 'fatal').length, cap: errs.filter(e => e.kind === 'cap').length,
        other: errs.filter(e => e.kind === 'error').length, last: lastErr ? one(lastErr.what, 120) : null, lastFatal: lastFatal ? one(lastFatal.what, 120) : null } : null,
      mail: mail ? { unacked: mail.unacked, oldestAgeMin: ageMin(mail.oldestAt, now) } : null,
      hand: pool ? { state: holding ? 'holding' : pool.state, cell: pool.cell ?? null, holding } : null,
      session: pane?.sessionId ?? null,
    };
  });
  // LOOP-TAB-PARITY ② (대표 11-30 «탭과 루프의 갭»): the loop agents sit in the same table as the seats (a pane row of the same
  // address keeps its pane facts and gains the loop field) — not one «↻ LOOPS (n)» line with lastTurn null.
  const loopAgentRows = mergeLoopAgents(rows, src.loopAgents ?? null, now);
  const order: Record<SeatRole, number> = { coordinator: 0, hand: 1, loop: 2, other: 3 };
  rows.sort((a, b) => order[a.role] - order[b.role] || a.seat.localeCompare(b.seat));

  const handCounts = countIdleHands(src.panes && rows.flatMap<KpiHand>(row => {
    if (row.pane === 'NO-PANE' || row.pane === 'EXITED') {
      return row.hand ? [{ seat: row.seat, state: 'no-pane' }] : [];
    }
    const idle = row.pane === 'IDLE' && !row.stalled && row.hand?.state !== 'working';
    return [{ seat: row.seat, state: idle ? 'idle' : 'working' }];
  }), src.kpi?.idleWithWork ?? null);
  const hands = src.pool && handCounts.noPane !== null ? {
    idle: rows.filter(r => r.hand?.state === 'idle').length, holding: rows.filter(r => r.hand?.holding).length,
    working: rows.filter(r => r.hand?.state === 'working').length, noPane: handCounts.noPane,
  } : null;
  const groups = src.blocks ? blockedOn(src.blocks, now, src.holdLedger) : null;
  const activeHolds = src.holdLedger ? src.holdLedger.filter(h => h.state === 'active' && Date.parse(h.expiresAt) > now.getTime()) : null;
  const stuckHands = summarizeStuckHands({
    blocks: src.blocks,
    handsRaised: src.hands,
    remotePanes: src.remotePanes ?? null,
    nowMs: now.getTime(),
    recentWindowMin: RECENT_WINDOW_MIN,
  });
  const base: Omit<FedSnapshot, 'anomalies'> = {
    at: now.toISOString(), installedSha: src.installedSha, seats: rows,
    totals: { seats: rows.length - loopAgentRows, hands, ...(src.loopAgents !== undefined ? { loopAgents: src.loopAgents ? src.loopAgents.length : null } : {}) },
    handsRaised: src.hands ? src.hands.slice().sort((a, b) => b.waitedMs - a.waitedMs) : null,
    holds: { landingFreeze: src.landingFreeze, landHolds: src.landHolds, blockedOn: groups, ledger: activeHolds ? { active: activeHolds.length, ids: activeHolds.map(h => h.id) } : null },
    commitments: src.commitments, land: src.land, judge: src.judge, loops: src.loops, release: src.release,
    kpi: src.kpi ? { ...src.kpi, idleWithWork: handCounts.idleWithWork } : null,
    ...(src.world !== undefined ? { world: src.world } : {}),
    ...(src.overlap !== undefined ? { overlap: src.overlap } : {}),
    ...(src.budget !== undefined ? { budget: src.budget } : {}),
    ...((w) => (w.length ? { waitingMissing: w } : {}))(waitingOnMissing(src, rows, now)),
    ...(src.openBlocks !== undefined ? { openBlocks: src.openBlocks } : {}),
    ...(src.panes ? { blockedSeats: blockedSeatsLine(blockedSeatsSummary(src.panes.map((p) => ({ seat: p.seat, status: p.status ? { ...p.status, source: p.status.source ?? 'reported' } : undefined })),
      now.getTime(), (seat) => [...(src.hands ?? [])].reverse().find((h) => up(h.blockedSeat) === up(seat))?.to)) } : {}),
    ...(stuckHands.total > 0 ? { stuckHands } : {}),
    ...(src.remotePanes && src.remotePanes.length > 0 ? { remotePanes: src.remotePanes } : {}),
    unmeasured: src.unmeasured,
  };
  return { ...base, anomalies: detectAnomalies(base, now) };
}

/** MAIL-DEAD-ADDRESS-GUARD ② — every open wait (✋ receiver · recent block `on` · unanswered request) against who can answer. */
function waitingOnMissing(src: FedSources, rows: readonly SeatRow[], now: Date): WaitingFinding[] {
  const waits: WaitIn[] = [];
  for (const h of src.hands ?? []) waits.push({ waiter: h.blockedSeat || h.from, party: h.to, via: `✋ #${h.id}` });
  for (const b of src.blocks ?? []) {
    const a = ageMin(b.at, now);
    if (b.on && a !== null && a <= RECENT_WINDOW_MIN) waits.push({ waiter: b.by, party: b.on, via: `block ${b.cell}` });
  }
  waits.push(...(src.waits ?? []));
  const seats = new Map(rows.map(r => [r.seat, { seat: r.seat, role: r.role, pane: r.pane, since: r.since, ...(r.loop ? { loop: { l0: r.loop.l0, voice: r.loop.voice ?? null } } : {}) }] as const));
  return detectWaitingOnMissing(waits, src.addressBook ?? null, seats, now);
}

/** Pure: the named anomaly rules over a snapshot (red first). */
export function detectAnomalies(s: Omit<FedSnapshot, 'anomalies'>, now: Date): Anomaly[] {
  const out: Anomaly[] = [];
  for (const w of s.waitingMissing ?? []) out.push({ rule: WAITING_MISSING_RULE, seat: w.waiter, severity: 'red', why: `${w.waiter} waits on ${w.party} (${w.via.slice(0, 3).join(' · ')}) — ${one(w.why, 160)}` });
  for (const h of s.handsRaised ?? []) {
    const min = Math.round(h.waitedMs / 60_000);
    if (min >= HAND_UNANSWERED_MIN) out.push({ rule: 'hand-unanswered', seat: up(h.to), severity: 'red',
      why: `✋ #${h.id} ${up(h.from)}→${up(h.to)} unanswered ${humanAge(min)} (≥${HAND_UNANSWERED_MIN}m) — ${one(h.reason, 70)}` });
  }
  for (const g of s.holds.blockedOn ?? []) {
    if (g.hands.length < HOLD_FREEZE_HANDS) continue;
    if (g.unregistered) {
      out.push({ rule: 'hold-unregistered', seat: g.on, severity: 'yellow',
        why: `${g.on} HOLD-like blocks on ${g.hands.length} hands with no registered HOLD (${g.hands.slice(0, 4).join(',')}${g.hands.length > 4 ? ',…' : ''}) — register: eln hold add --owner ${g.on} --cells … --expires 2h --unlock … · ${one(g.sample, 60)}` });
      continue;
    }
    out.push({ rule: g.hold ? 'hold-freeze' : 'blocked-on', seat: g.on, severity: g.hold ? 'red' : 'yellow',
      why: `${g.on} ${g.hold ? 'HOLD freezes' : 'blocks'} ${g.hands.length} hands in ${RECENT_WINDOW_MIN}m (${g.hands.slice(0, 4).join(',')}${g.hands.length > 4 ? ',…' : ''}) — ${one(g.sample, 80)}` });
  }
  if (s.holds.landingFreeze) out.push({ rule: 'landing-freeze', severity: 'red', why: `landing frozen by ${s.holds.landingFreeze.by}: ${one(s.holds.landingFreeze.reason, 80)}${s.holds.landingFreeze.until ? ` until ${s.holds.landingFreeze.until}` : ''}` });
  if (s.commitments && s.commitments.overdue >= COMMITMENTS_OVERDUE_MAX) out.push({ rule: 'commitments-overdue', seat: s.commitments.seat, severity: 'red',
    why: `${s.commitments.seat} has ${s.commitments.overdue} overdue commitments (≥${COMMITMENTS_OVERDUE_MAX}) · open ${s.commitments.open} — eln commitment list --seat ${s.commitments.seat}` });
  for (const r of s.seats) {
    if (r.errors && r.errors.fatal > 0) out.push({ rule: 'turn-lost', seat: r.seat, severity: 'red', why: `${r.seat} lost ${r.errors.fatal} turn(s) in ${RECENT_WINDOW_MIN}m — ${r.errors.lastFatal ?? '?'}` });
    if (r.errors && r.errors.cap >= CAP_REFUSALS_MAX) out.push({ rule: 'cap-refusals', seat: r.seat, severity: 'yellow', why: `${r.seat} ${r.errors.cap} turns dropped by Cap (no retry) in ${RECENT_WINDOW_MIN}m (≥${CAP_REFUSALS_MAX})` });
    if (r.role === 'coordinator' && r.mail && (r.mail.unacked >= MAIL_BACKLOG_COUNT || (r.mail.unacked > 0 && (r.mail.oldestAgeMin ?? 0) >= MAIL_OLDEST_MIN))) {
      out.push({ rule: 'mail-backlog', seat: r.seat, severity: r.mail.unacked >= MAIL_BACKLOG_COUNT ? 'red' : 'yellow',
        why: `${r.seat} ${r.mail.unacked} unacked · oldest ${humanAge(r.mail.oldestAgeMin)} (≥${MAIL_BACKLOG_COUNT} or ≥${MAIL_OLDEST_MIN}m)` });
    }
    if (r.role === 'coordinator' && r.lastTurn && (r.lastTurn.outcome === 'failed' || r.lastTurn.outcome === 'no-op')) {
      out.push({ rule: `last-turn-${r.lastTurn.outcome}`, seat: r.seat, severity: r.lastTurn.outcome === 'failed' ? 'red' : 'yellow',
        why: `${r.seat} last turn ${r.lastTurn.outcome}${r.lastTurn.at ? ` @${clockOf(r.lastTurn.at)}` : ''}${r.lastTurn.why ? ` — ${one(r.lastTurn.why, 90)}` : ''}` });
    }
    if (r.build.sha && r.build.desired && r.build.sha !== r.build.desired && r.pane !== 'NO-PANE' && r.pane !== 'EXITED') {
      out.push({ rule: 'stale-build', seat: r.seat, severity: 'yellow', why: `${r.seat} runs build ${r.build.sha.slice(0, 10)}, desired ${r.build.desired.slice(0, 10)}${r.build.age ? ` (${r.build.age})` : ''}` });
    }
    if (r.stalled) out.push({ rule: 'stalled-pane', seat: r.seat, severity: 'red', why: `${r.seat} pane stalled (${r.pane} since ${r.since ? clockOf(r.since) : '?'})` });
    if (r.role === 'coordinator' && r.pane === 'NO-PANE') out.push({ rule: 'coordinator-no-pane', seat: r.seat, severity: 'red', why: `${r.seat} has no live pane` });
    // LOOP-TAB-PARITY ②: a live loop agent that stopped ticking (past its own cadence) or never ticked — its L0 is named
    if (r.loop && r.loop.level === 'live' && (r.loop.state === 'stalled' || r.loop.state === 'never')) out.push({ rule: 'loop-stalled', seat: r.seat, severity: 'yellow',
      why: `${r.seat} loop agent ${r.loop.state === 'never' ? 'never ticked' : `last tick ${humanAge(r.loop.lastTickAgeMin)} ago`} (L0 ${r.loop.l0} · space ${r.loop.space}) — eln loop view ${r.loop.agent}` });
  }
  for (const seat of s.kpi?.idleWithWork ?? []) out.push({ rule: 'idle-with-work', seat, severity: 'yellow', why: `${seat} idle with READY work` });
  if (s.land) {
    const a = ageMin(s.land.lastAt, now);
    if (a === null || a >= LAND_STALE_MIN) out.push({ rule: 'land-stale', severity: 'yellow', why: `land graph last row ${a === null ? 'never' : `${humanAge(a)} ago`} (≥${LAND_STALE_MIN}m) · pending ${s.land.pending} · mode ${s.land.mode}` });
  }
  if (s.judge && (s.judge.queue >= JUDGE_QUEUE_MAX || (s.judge.medianWaitMin ?? 0) >= JUDGE_WAIT_MIN)) out.push({ rule: 'judge-queue', severity: 'yellow', why: `judge queue ${s.judge.queue} · median wait ${humanAge(s.judge.medianWaitMin === null ? null : Math.round(s.judge.medianWaitMin))}` });
  if (s.loops && (s.loops.failed + s.loops.goalNotMet) > 0) out.push({ rule: 'loops-failing', severity: s.loops.failed > 0 ? 'red' : 'yellow',
    why: `loops in ${humanAge(s.loops.windowMin)}: ${s.loops.failed} failed · ${s.loops.goalNotMet} goal-not-met (${s.loops.failing.slice(0, 4).join(',')})` });
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'red' ? -1 : 1));
}

const clockOf = (iso: string): string => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '--:--' : d.toTimeString().slice(0, 5); };

/** The anomaly block (≤ maxChars): one head line, one line per anomaly, «… N more» when cut. '' when none. */
export function formatAnomalies(s: Pick<FedSnapshot, 'at' | 'anomalies' | 'unmeasured'>, maxChars = ANOMALY_MAX_CHARS): string {
  if (!s.anomalies.length) return '';
  const red = s.anomalies.filter(a => a.severity === 'red').length;
  const head = `[fed snapshot ${clockOf(s.at)} · ${s.anomalies.length} anomalies (${red} red)]`;
  const lines = [head];
  let used = head.length;
  for (let i = 0; i < s.anomalies.length; i++) {
    const a = s.anomalies[i]!;
    const line = `${a.severity === 'red' ? '✘' : '⚠'} [${a.rule}] ${a.why}`;
    const rest = s.anomalies.length - i - 1;
    const reserve = rest > 0 ? 40 : 0;
    if (used + 1 + line.length + reserve > maxChars) { lines.push(`… ${s.anomalies.length - i} more — eln fed snapshot --anomalies`); break; }
    lines.push(line); used += 1 + line.length;
  }
  return lines.join('\n');
}

const pad = (s: string, n: number): string => (Array.from(s).length >= n ? `${Array.from(s).slice(0, n - 1).join('')}… ` : s + ' '.repeat(n - Array.from(s).length + 1));

/** Human table: federation head, one row per seat, the federation lines, the anomalies. */
export function formatSnapshot(s: FedSnapshot, opts: { all?: boolean } = {}): string {
  const out: string[] = [];
  const h = s.totals.hands;
  // OP-OBSERVE-LANDED neighbour (11-27 22:39): «hands idle 0» here vs «idle-with-work 11» in `fed kpi` read as a contradiction.
  // They are two measures: the pool's FREE hands (no cell claimed, pane idle) and the KPI's hands whose pane went idle while
  // work was ready (a hand idle on its own claimed cell counts there, «working» here). Both are named on the head line.
  const iww = s.kpi?.idleWithWork?.length ?? '?';
  const la = s.totals.loopAgents;
  out.push(`fed snapshot ${s.at}${s.mode === 'light' ? ` · light (judge/pool enrichment from --advanced ${s.advancedAgeMin === null || s.advancedAgeMin === undefined ? 'none' : `${s.advancedAgeMin}m ago`})` : s.mode === 'advanced' ? ' · advanced' : ''} · build ${(s.installedSha ?? '?').slice(0, 10)} · seats ${s.totals.seats}${la === undefined ? '' : ` · loop agents ${la ?? '?'}`}${h ? ` · hands free ${h.idle} (no cell) · holding ${h.holding} · working ${h.working} (cell or busy) · no-pane ${h.noPane}` : ' · hands ?'} · idle-with-work ${iww} (pane idle · work ready · = fed kpi)`);
  out.push(`${pad('SEAT', 14)}${pad('ROLE', 6)}${pad('SPACE', 6)}${pad('HOST', 8)}${pad('PANE', 8)}${pad('BUILD', 9)}${pad('Q', 3)}${pad('LAST TURN', 16)}${pad('ERR f/c/o', 9)}${pad('MAIL', 10)}HAND`);
  const hidden = opts.all ? 0 : s.seats.filter(r => r.pane === 'NO-PANE' && r.role === 'hand').length;
  // LOOP-TAB-PARITY ②: with loop agent rows the «↻ LOOPS (n)» tab line says nothing more (--all keeps it)
  const loopTabHidden = !opts.all && s.seats.some(r => r.loop);
  for (const r of s.seats) {
    if (!opts.all && r.pane === 'NO-PANE' && r.role === 'hand') continue;
    if (loopTabHidden && r.seat.startsWith('↻') && !r.loop) continue;
    const turn = r.loop ? `tick ${humanAge(r.loop.lastTickAgeMin)}${r.loop.lastTickAgeMin === null ? '' : ' ago'}`
      : r.lastTurn ? `${r.lastTurn.outcome}${r.lastTurn.at ? ` ${clockOf(r.lastTurn.at)}` : ''}` : '-';
    const err = r.errors ? `${r.errors.fatal}/${r.errors.cap}/${r.errors.other}` : '?';
    const mail = r.mail ? `${r.mail.unacked}${r.mail.unacked ? `/${humanAge(r.mail.oldestAgeMin)}` : ''}` : '?';
    const build = r.build.sha ? `${r.build.sha.slice(0, 7)}${r.build.desired && r.build.desired !== r.build.sha ? '!' : ''}` : '-';
    const hand = r.hand ? `${r.hand.state}${r.hand.cell ? ` ${r.hand.cell}` : ''}` : '';
    const loopTail = r.loop ? `${hand ? ' · ' : ''}${r.loop.space}/L0 ${r.loop.l0}${r.loop.action ? ` · ${r.loop.action}` : ''}` : '';
    // HND-ONE-SPACE: SPACE = the logical space (every host's hands read HND) · HOST = where the pane runs (a badge, not a space).
    out.push(`${pad(r.seat, 14)}${pad(r.role.slice(0, 5), 6)}${pad(r.workspace ?? '-', 6)}${pad(r.host ?? '-', 8)}${pad(r.pane.slice(0, 7) + (r.stalled ? '!' : ''), 8)}${pad(build, 9)}${pad(r.queue === null ? '?' : String(r.queue), 3)}${pad(turn, 16)}${pad(err, 9)}${pad(mail, 10)}${hand}${loopTail}`);
  }
  if (hidden) out.push(`(${hidden} declared hands without a pane hidden — --all shows them)`);
  const u = (v: unknown) => (v === null || v === undefined ? '?' : String(v));
  out.push(`✋ open ${s.handsRaised ? s.handsRaised.length : '?'}${s.handsRaised?.length ? ` (oldest ${humanAge(Math.round(s.handsRaised[0]!.waitedMs / 60_000))} #${s.handsRaised[0]!.id})` : ''}` +
    ` · holds: freeze ${s.holds.landingFreeze ? 'ON' : 'off'} · land holds ${s.holds.landHolds ? s.holds.landHolds.length : '?'}` +
    ` · blocked on ${s.holds.blockedOn ? s.holds.blockedOn.filter(g => g.hands.length).map(g => `${g.on}×${g.hands.length}${g.hold ? '(HOLD)' : ''}`).slice(0, 5).join(' ') || 'none' : '?'}`);
  if (s.blockedSeats) out.push(s.blockedSeats);
  if (s.stuckHands && s.stuckHands.total > 0) out.push(s.stuckHands.line);
  if (s.remotePanes && s.remotePanes.length > 0) {
    out.push(`remote panels: ${s.remotePanes.map(p => `${p.seat}@${p.host}=${p.state}${p.state === 'unknown' && p.unknownReason ? `(${p.unknownReason})` : p.state === 'blocked' && p.waitingOn ? `(on ${p.waitingOn})` : ''}`).join(' · ')}`);
  }
  if (s.openBlocks !== undefined) out.push(s.openBlocks ? openBlocksLine(s.openBlocks) : 'open blocks ?');
  out.push(`commitments ${s.commitments ? `${s.commitments.seat} open ${s.commitments.open} · overdue ${s.commitments.overdue} · action ${s.commitments.action}` : '?'}` +
    ` · land ${s.land ? `${s.land.mode} last ${s.land.lastAt ? clockOf(s.land.lastAt) : 'never'} · today ${s.land.landedToday} · pending ${s.land.pending}` : '?'}` +
    ` · judge ${s.judge ? `${s.judge.queue} (median ${s.judge.medianWaitMin === null ? '?' : `${Math.round(s.judge.medianWaitMin)}m`})` : '?'}`);
  out.push(`loops ${s.loops ? `${humanAge(s.loops.windowMin)}: ok ${s.loops.ok} · memo-skipped ${s.loops.memoSkipped ?? 0} · goal-not-met ${s.loops.goalNotMet} · failed ${s.loops.failed} · running ${s.loops.running}` : '?'}` +
    ` · release ${s.release ? `${s.release.version} green ${s.release.green} · yellow ${s.release.yellow} / ${s.release.total}` : '?'}` +
    ` · landed/h ${s.kpi?.landedPerHour ?? 'unknown'} (source: ${LAND_SOURCE}) · OP inbound/h ${u(s.kpi?.opInboundPerHour)}`);
  if (s.world !== undefined) out.push(s.world ? s.world.line : '세계: ? (lease ledger unread)');
  if (s.overlap !== undefined) out.push(s.overlap ? `기능 겹침: 강한 겹침 ${s.overlap.strong} 쌍 · 이탈 처리 ${s.overlap.abandon} (eln land overlap)` : '기능 겹침: ? (feature-overlap ledger unread)');
  if (s.budget) out.push(s.budget);
  if (s.unmeasured.length) out.push(`unmeasured: ${s.unmeasured.join(' · ')}`);
  const block = formatAnomalies(s, 4_000);
  out.push(block || 'anomalies: none');
  return out.join('\n');
}
