// RESOURCE-OPT-HOURLY (OP trace 11-25 lever L1) — the matching table: idle seats × open work, from ledgers only (no LLM).
//
// S: on 11-25 OP's loop was a reply collector — 57 of 62 wakes collected replies, the retro read «30분마다 유휴 탭 가속»
//    ten times and ran it zero times, and idle seats stayed at 23–26 all day.
// C: nothing put «idle seat × open cell» in front of OP as a decision it had to close; the numbers sat in op-eval.
// Q: what does OP get every hour so that the only way out of the turn is to dispose of each idle seat and open item?
// A: this table — idle seats (els list · since), unowned / 2h-stalled 🟡 cells of the current release (P0 → P1 → rest),
//    open non-draft PRs without a pregate receipt for their CURRENT head (by author seat), and the judge queue with its
//    age. Each row carries an id (RO-n) that the assignment turn must close with an action or a reject reason
//    (assignment-gate.ts). Pure: every input is passed in, so fixtures decide the table.

export const RESOURCE_OPT_STALL_MS = 2 * 60 * 60_000;
import { wipWriterSeat } from '../seat/wip-writer.js';
import { isJudgeHand } from '../seat/hand-pool.js';
import { comparePull, liveWriter, pullClass, type PullPolicy } from '../kit/work-pull/index.js';
import { pickByArea } from '../kit/seat-area/index.js';

export const RESOURCE_OPT_JUDGE_AGE_MS = 30 * 60_000;
export const RESOURCE_OPT_ROW_CAP = 20;

export interface PaneIn { seat?: string; state: string; since?: number }
export interface CellIn { id: string; title: string; status: string; owner?: string; priority?: string; updatedAt: string; evidence?: string; reserve?: true; updatedBy?: string; writer?: { seat: string; at: string }; predecessors?: readonly string[] }
export interface PrIn { number: number; headSha: string; branch: string; title?: string; isDraft: boolean }
export interface JudgeIn { id: string; owner?: string | null; sinceMs: number; pr?: number }

export interface MatchingInput {
  now: number;
  version: string;
  /** The HQ coordinator seat — never matched to work itself. */
  hqSeat: string;
  panes: readonly PaneIn[];
  cells: readonly CellIn[];
  /** Writer holds use the same window as the assignment guard. */
  writerWindowMs?: number;
  /**
   * SEAT-POOL-IDLE-IGNORES-WIP — seats holding an ACTIVE work (WIP) lease (nexus cell-writer-leases via
   * `activeWipSeats`). Never an idle row, never an assignment candidate: the idle-hand KPI counts only hands with
   * no live lease, so a holder behind an IDLE pane is not offered (and WIP-1 does not refuse it). Absent = the
   * lease ledger was not read (the pre-lease table).
   */
  wipLeaseSeats?: ReadonlySet<string>;
  prs: readonly PrIn[];
  /** Pregate GREEN lane directory names `<PR>-<head12>-<host>`. */
  greenLanes: readonly string[];
  judgeQueue: readonly JudgeIn[];
  /** Sources that could not be read — shown in the prompt, never silently empty. */
  unmeasured?: readonly string[];
  /**
   * MATCHING-FALL-THROUGH (SIM-STEWARD-AB-1125 FU 8) — assignments the steward tried and SeatAssign refused. A pair
   * (`seat` set) is never offered again; a cell-wide refusal (no `seat` · e.g. a live writer holds the cell's paths) takes
   * the cell out of matching, so the idle seat falls through to the next candidate cell instead of idling all hour.
   */
  refused?: ReadonlyArray<{ readonly cell: string; readonly seat?: string }>;
  /**
   * STEWARD-RX-CURRENT-PLAN — maker ≠ judge: a seat on the judge side (org-map role judge · federation role · ladder
   * parent) is never an implementer candidate. JUD·JUDGE·REVIEW ids are excluded even without this predicate.
   */
  isJudge?: (seat: string) => boolean;
  /**
   * WORK-PULL-REACHES-ROSTER — the shared «ready for a hand» policy (graphs/policies/work-pull.yaml) ⊕ OP's roster rank:
   * the open-work order is the one `eln work next` and the steward use (roster class → rank → priority), a «[WIP 잔류 …]»
   * cell is never offered, and a cell a hand is live-writing (writer claim · pane not idle) is that hand's. Absent = the
   * pre-policy table (P0 → P1 → P2 → none).
   */
  pull?: { readonly policy: PullPolicy; readonly rosterRank?: ReadonlyMap<string, number> };
  /**
   * SEAT-AREA-GUARD (graphs/policies/seat-roles.yaml · kit/seat-area seatTakesCell) — may this idle seat be handed this cell?
   * false = the pair is never offered (MK/UX get only cells inside their areas · non-pool seats none) and the cell falls
   * through to the next idle seat. Absent = every pair fits (the pre-policy table). A throw = fits.
   */
  seatFit?: (seat: string, cellId: string) => { readonly ok: boolean; readonly area?: boolean };
  /**
   * STEWARD-MATCHING-POOL-AND-PREDECESSOR-GUARD — may this seat be handed cells (seat-roles `pool` flag)? A cell owned
   * by a pool:false seat is its owner's own disposition (the coordinator lends it via pool.lend when it chooses), so it
   * never becomes an assign row — not back to the idle owner, not handed to another seat. Absent = the pre-guard table
   * (every owner eligible). A throw = eligible (fail-soft, like seatFit).
   */
  isPoolSeat?: (seat: string) => boolean;
}

export type MatchingRow =
  | { id: string; kind: 'assign'; seat: string; idleMin: number | null; cell: string; title: string; priority: string; why: 'unowned' | 'stalled' | 'owner-idle' }
  /** head = 12-char short (table text · receipt lane) · headSha = the full head (the gate desk's pregate-light param). */
  | { id: string; kind: 'pregate'; seat: string; branch: string; pr: number; head: string; headSha?: string; title: string }
  | { id: string; kind: 'judge'; cell: string; owner: string | null; ageMin: number; pr: number | null }
  | { id: string; kind: 'idle'; seat: string; idleMin: number | null };

export interface MatchingSummary {
  idle: number;
  unowned: number;
  stalled: number;
  prsWithoutReceipt: number;
  judgeQueue: number;
  judgeOldestMin: number | null;
  /** Cells that got no idle seat (more work than idle seats). */
  unmatchedCells: number;
  /** Rows beyond RESOURCE_OPT_ROW_CAP (not in this table). */
  overflow: number;
}

export interface MatchingTable { at: number; version: string; hqSeat: string; rows: MatchingRow[]; summary: MatchingSummary; unmeasured: string[] }

const PRIORITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2 };
const rank = (priority: string | undefined): number => PRIORITY_RANK[priority ?? ''] ?? 3;
const minutes = (ms: number): number => Math.max(0, Math.floor(ms / 60_000));

/** The seat part of an owner (`TC-H-CX-3`, `TC/golden`, `OP:sub` → `TC-H-CX-3`, `TC`, `OP`). */
export function ownerSeat(owner: string | undefined | null): string | null {
  const seat = (owner ?? '').trim().split(/[/:\s]/u)[0]?.toUpperCase() ?? '';
  return seat ? seat : null;
}

/** Author seat of a PR from its branch prefix (`tc-h-cx-2/x` → `TC-H-CX-2` · `cc2/x` → `CC2` · no prefix → null). */
export function seatFromBranch(branch: string): string | null {
  const slash = branch.indexOf('/');
  if (slash <= 0) return null;
  const head = branch.slice(0, slash);
  return /^[a-z][a-z0-9-]{0,31}$/u.test(head) ? head.toUpperCase() : null;
}

/** A pregate receipt for this exact head: a GREEN lane `<PR>-<head12>-<host>`. */
export function hasSameHeadReceipt(pr: number, headSha: string, lanes: readonly string[]): boolean {
  const prefix = `${pr}-${headSha.slice(0, 12).toLowerCase()}-`;
  return headSha.length >= 12 && lanes.some((lane) => lane.startsWith(prefix));
}

/** Open non-draft PRs without a same-head receipt (PR order) · author seat = branch prefix when it is a known seat, else UNKNOWN.
 *  Shared by the full table and the steward's pregate-only sweep (PREGATE-RESUBMIT-ORPHAN-HEAD). */
export function pregateRows(prs: readonly PrIn[], greenLanes: readonly string[], knownSeats: ReadonlySet<string>): Array<Omit<Extract<MatchingRow, { kind: 'pregate' }>, 'id'>> {
  return prs.filter((pr) => !pr.isDraft && !hasSameHeadReceipt(pr.number, pr.headSha, greenLanes))
    .sort((a, b) => a.number - b.number)
    .map((pr) => {
      const author = seatFromBranch(pr.branch);
      return { kind: 'pregate' as const, seat: author && knownSeats.has(author) ? author : 'UNKNOWN', branch: pr.branch, pr: pr.number, head: pr.headSha.slice(0, 12), headSha: pr.headSha, title: (pr.title ?? '').slice(0, 80) };
    });
}

export function buildMatchingTable(input: MatchingInput): MatchingTable {
  const hq = input.hqSeat.toUpperCase();
  const judgeSide = (seat: string): boolean => {
    if (isJudgeHand(seat)) return true;
    try { return input.isJudge?.(seat) === true; } catch { return false; }
  };
  const heldWriters = new Map<string, string>();
  if (input.writerWindowMs !== undefined) {
    for (const cell of input.cells) {
      if (cell.status !== 'yellow') continue;
      const writer = wipWriterSeat(cell, input.now, input.writerWindowMs);
      if (writer) heldWriters.set(cell.id, writer);
    }
  }
  const busyWriters = new Set(heldWriters.values());
  // Idle seats: one per seat (oldest idle since wins), never the HQ coordinator itself; oldest idle first.
  const idleBySeat = new Map<string, number | null>();
  for (const pane of input.panes) {
    const seat = pane.seat?.trim().toUpperCase();
    if (!seat || seat === hq || pane.state !== 'IDLE' || busyWriters.has(seat) || judgeSide(seat) || input.wipLeaseSeats?.has(seat)) continue;
    const since = typeof pane.since === 'number' && Number.isFinite(pane.since) ? pane.since : null;
    const prior = idleBySeat.get(seat);
    if (prior === undefined || (since !== null && (prior === null || since < prior))) idleBySeat.set(seat, since);
  }
  const idle = [...idleBySeat.entries()]
    .sort((a, b) => (a[1] ?? Infinity) - (b[1] ?? Infinity) || a[0].localeCompare(b[0]))
    .map(([seat, since]) => ({ seat, idleMin: since === null ? null : minutes(input.now - since) }));

  // Open work: 🟡 cells with no owner, or with no movement for 2h. P0 → P1 → P2 → none; unowned before stalled; oldest first.
  // STEWARD-READY-LANES (11-28 01:11Z: MSG-ACK-MULTI-ID «P1 stalled» → TC-H-CX-3 · COORD-RIGHTS-INVENTORY → TC-H-CX-7): a
  // judge-queue cell (green-triage lane a · merged ⊕ receipt) is a `judge` row, never an `assign` row to a hand.
  const judgeIds = new Set(input.judgeQueue.map((item) => item.id));
  const pull = input.pull;
  const idlePane = new Set(input.panes.filter((p) => p.state === 'IDLE' && p.seat).map((p) => p.seat!.trim().toUpperCase()));
  // The shared live-writer rule (kit/work-pull liveWriter): the writer's pane not idle counts as activity now.
  const writing = (cell: CellIn): boolean => {
    const w = cell.writer?.seat?.trim().toUpperCase();
    if (!w || !pull) return false;
    return liveWriter(cell, { nowMs: input.now, ...(idlePane.has(w) ? {} : { activityMs: input.now }) }, pull.policy) !== undefined;
  };
  // STEWARD-MATCHING-POOL-AND-PREDECESSOR-GUARD: a cell whose predecessors are not all green (or done — the same
  // every-met rule the work door uses, kit/work-pull) is not claimable yet, and a cell owned by a pool:false seat is
  // its owner's own disposition — neither is the steward's to auto-assign, so neither becomes an assign row. A
  // predecessor this board cannot see is fail-closed (never offered).
  const poolOf = (seat: string): boolean => { try { return input.isPoolSeat?.(seat) !== false; } catch { return true; } };
  const statusById = new Map(input.cells.map((cell) => [cell.id, cell.status] as const));
  const predecessorsMet = (cell: CellIn): boolean => (cell.predecessors ?? []).every((p) => { const s = statusById.get(p); return s === 'green' || s === 'done'; });
  const open = input.cells.filter((cell) => cell.status === 'yellow' && !judgeIds.has(cell.id) && !heldWriters.has(cell.id))
    .filter((cell) => !pull || (pullClass(cell, pull.policy) !== 'never' && !writing(cell)))
    .filter(predecessorsMet)
    .filter((cell) => { const owner = ownerSeat(cell.owner); return owner === null || poolOf(owner); })
    .flatMap((cell) => {
    const owner = ownerSeat(cell.owner);
    const updated = Date.parse(cell.updatedAt);
    const stalled = Number.isFinite(updated) && input.now - updated >= RESOURCE_OPT_STALL_MS;
    if (owner && !stalled) return [];
    return [{ cell, owner, updated: Number.isFinite(updated) ? updated : 0 }];
  }).sort((a, b) => (pull ? comparePull(a.cell, b.cell, pull.policy, pull.rosterRank) : rank(a.cell.priority) - rank(b.cell.priority))
    || Number(a.owner !== null) - Number(b.owner !== null) || a.updated - b.updated);

  const free = new Map(idle.map((row) => [row.seat, row] as const));
  const picked = new Map<string, { seat: string; idleMin: number | null }>();
  const refusedCells = new Set((input.refused ?? []).filter((r) => !r.seat).map((r) => r.cell.toUpperCase()));
  const refusedPairs = new Set((input.refused ?? []).filter((r) => r.seat).map((r) => `${r.cell.toUpperCase()}|${r.seat!.toUpperCase()}`));
  const fitOf = (cellId: string, seat: string): { ok: boolean; area?: boolean } => { try { return input.seatFit?.(seat, cellId) ?? { ok: true }; } catch { return { ok: true }; } };
  const fits = (cellId: string, seat: string): boolean => fitOf(cellId, seat).ok;
  const allowed = (cellId: string, seat: string): boolean => !refusedCells.has(cellId.toUpperCase()) && !refusedPairs.has(`${cellId.toUpperCase()}|${seat}`) && fits(cellId, seat);
  // Pass 1: a stalled cell whose owner sits idle goes back to that owner (no hand-over cost, the owner knows the cell).
  for (const { cell, owner } of open) {
    if (owner && free.has(owner) && allowed(cell.id, owner)) { picked.set(cell.id, free.get(owner)!); free.delete(owner); }
  }
  // Pass 2: the rest in priority order to the longest-idle seat this cell was not refused for — a seat that fits it by area
  // first (SEAT-AREA-GUARD · kit/seat-area pickByArea), else the longest-idle general hand.
  for (const { cell } of open) {
    if (picked.has(cell.id)) continue;
    const rows = [...free.values()].filter((row) => allowed(cell.id, row.seat));
    const next = rows[pickByArea(rows, (row) => row.seat, input.seatFit ? (seat) => fitOf(cell.id, seat) : undefined)];
    if (!next) continue;
    picked.set(cell.id, next);
    free.delete(next.seat);
  }
  const assign: Array<Omit<Extract<MatchingRow, { kind: 'assign' }>, 'id'>> = [];
  let unmatchedCells = 0;
  for (const { cell, owner } of open) {
    const pick = picked.get(cell.id);
    if (!pick) { unmatchedCells += 1; continue; }
    assign.push({ kind: 'assign', seat: pick.seat, idleMin: pick.idleMin, cell: cell.id, title: cell.title.split(/\r?\n/u)[0]!.slice(0, 80),
      priority: cell.priority ?? '-', why: owner === null ? 'unowned' : owner === pick.seat ? 'owner-idle' : 'stalled' });
  }

  // Author seat = the branch prefix when it names a seat seen in the ledgers (a pane or a cell owner); else UNKNOWN.
  const knownSeats = new Set([...input.panes.flatMap((pane) => (pane.seat ? [pane.seat.trim().toUpperCase()] : [])),
    ...input.cells.flatMap((cell) => { const seat = ownerSeat(cell.owner); return seat ? [seat] : []; })]);
  const pregate = pregateRows(input.prs, input.greenLanes, knownSeats);

  const judgeAll = input.judgeQueue.map((item) => ({ item, ageMin: minutes(input.now - item.sinceMs) }));
  const judge = judgeAll.filter((row) => row.ageMin * 60_000 >= RESOURCE_OPT_JUDGE_AGE_MS).sort((a, b) => b.ageMin - a.ageMin)
    .map(({ item, ageMin }) => ({ kind: 'judge' as const, cell: item.id, owner: item.owner ?? null, ageMin, pr: item.pr ?? null }));

  const idleLeft = [...free.values()].map((row) => ({ kind: 'idle' as const, seat: row.seat, idleMin: row.idleMin }));

  const all = [...assign, ...pregate, ...judge, ...idleLeft];
  const rows = all.slice(0, RESOURCE_OPT_ROW_CAP).map((row, index) => ({ ...row, id: `RO-${index + 1}` }) as MatchingRow);
  return {
    at: input.now, version: input.version, hqSeat: hq, rows, unmeasured: [...(input.unmeasured ?? [])],
    summary: {
      idle: idle.length,
      unowned: open.filter((row) => row.owner === null).length,
      stalled: open.filter((row) => row.owner !== null).length,
      prsWithoutReceipt: pregate.length,
      judgeQueue: input.judgeQueue.length,
      judgeOldestMin: judgeAll.length ? Math.max(...judgeAll.map((row) => row.ageMin)) : null,
      unmatchedCells,
      overflow: Math.max(0, all.length - RESOURCE_OPT_ROW_CAP),
    },
  };
}

const idleText = (min: number | null): string => (min === null ? 'idle' : `idle ${min}m`);

/** One table row as the prompt shows it. */
export function rowLine(row: MatchingRow): string {
  switch (row.kind) {
    case 'assign': return `${row.id} assign · ${row.seat} (${idleText(row.idleMin)}) ← ${row.priority} ${row.cell} «${row.title}» (${row.why})`;
    case 'pregate': return `${row.id} pregate · #${row.pr} head ${row.head} by ${row.seat} (${row.branch}) — no same-head receipt «${row.title}»`;
    case 'judge': return `${row.id} judge · ${row.cell}${row.pr ? ` #${row.pr}` : ''} waiting ${row.ageMin}m${row.owner ? ` (owner ${row.owner})` : ''}`;
    case 'idle': return `${row.id} idle · ${row.seat} (${idleText(row.idleMin)}) — no matching cell in this table`;
  }
}

/** The summary as one log/board line: «idle 7 · unowned 4 · stalled 2 · PR no receipt 5 · judge 2 (oldest 74m)». */
export function summaryLine(s: MatchingSummary): string {
  return `idle ${s.idle} · unowned ${s.unowned} · stalled ${s.stalled} · PR no receipt ${s.prsWithoutReceipt} · judge ${s.judgeQueue}${s.judgeOldestMin !== null ? ` (oldest ${s.judgeOldestMin}m)` : ''}`;
}

const hhmm = (ms: number): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));

/** How to act on a row. SeatAssign (L2) is not on main yet — the mail + checklist owner pair is the action until it lands. */
// TODO(L2 SeatAssign): when `eln seat assign` / the SeatAssign tool lands, name it first here and in the gate's tool list.
export const RESOURCE_OPT_ACTIONS = [
  'assign: `eln msg post --from OP --to <SEAT> --kind assign --body "[RO-n] <cell> — <what> · done when <criterion>"` and `ELANOUS_TRACK=OP eln release checklist set <CELL> --version <v> --owner <SEAT>` (SeatAssign tool when present)',
  'pregate: `eln msg post --from OP --to <SEAT> --kind request --body "[RO-n] pregate #<PR> on its current head (light)"`',
  'judge / reassign: mail the judge seat or the new owner with "[RO-n]" in the body',
] as const;

/** The assignment turn's input: the table is the prompt; the contract says how the turn may end. */
export function formatAssignmentPrompt(table: MatchingTable, opts: { reopen?: { unhandled: readonly string[]; round: number; cap: number } } = {}): string {
  const head = opts.reopen
    ? `[resource-opt] assignment turn reopened (${opts.reopen.round}/${opts.reopen.cap}) — rows without an action or reject reason: ${opts.reopen.unhandled.join(', ')}`
    : `[resource-opt] ${hhmm(table.at)} hourly resource optimization — matching table from ledgers (no LLM) · release ${table.version}`;
  const rows = opts.reopen ? table.rows.filter((row) => opts.reopen!.unhandled.includes(row.id)) : table.rows;
  return [
    head,
    summaryLine(table.summary) + (table.summary.unmatchedCells ? ` · cells without an idle seat ${table.summary.unmatchedCells}` : '') + (table.summary.overflow ? ` · ${table.summary.overflow} more rows next hour` : ''),
    ...(table.unmeasured.length ? [`unmeasured: ${table.unmeasured.join(' · ')}`] : []),
    'Contract — every row ends this turn with exactly one of:',
    '  (a) an action whose tool call carries the row id (e.g. "[RO-3]" in the mail body): assignment, pregate request, reassignment;',
    '  (b) a reply line "RO-3 reject: <reason>".',
    'The turn reopens until every row has one (rows still open after the reopen cap are logged as unhandled).',
    ...RESOURCE_OPT_ACTIONS.map((line) => `- ${line}`),
    'Rows:',
    ...rows.map(rowLine),
  ].join('\n');
}

/**
 * LOOP-TRAFFIC R1 hand-off: the graph node auto-assigns what it can (`eln seat assign`) and passes on only the rows it
 * could not — the exception rows. Ids are kept so the node's run ledger and the assignment turn name the same rows.
 */
export function exceptionTable(table: MatchingTable, rowIds: readonly string[]): MatchingTable {
  const keep = new Set(rowIds);
  return { ...table, rows: table.rows.filter((row) => keep.has(row.id)) };
}
