// kit/work-pull — WORK-PULL-REACHES-ROSTER (0.3.39 P0 · Claude OP 11-28) — the ONE «ready for a hand» policy reader
// (graphs/policies/work-pull.yaml). Builds on STEWARD-READY-LANES (#40649: one cell-wait / lane rule) with the rest of the
// definition every consumer shares — `eln work next` · `eln work block` · the space steward (live R1 · steward:hq) · OP's
// assignment table:
//   · coordinator authority = ladder depth in `coordinator_depths` (HQ 1 ⊕ space coordinators 2 · from the ladder, no seat
//     names): a cell such a seat holds is the board — a hand claims it as WRITER, the coordinator stays owner
//   · order = roster rank (OP's roster ledger) → priority → the rest · reserve only when no roster cell is claimable ·
//     «[WIP 잔류 …]» never
//   · CHECKLIST-RESERVE-MARKER — reserve = the cell's native `reserve: true` (`eln release checklist add|set --reserve`).
//     LEGACY FALLBACK: an evidence first line starting with an `order.reserve_markers` prefix («[예비 …]») is still reserve,
//     so no cell changes class. Remove the fallback (and `reserve_markers`) once the board is migrated to the field.
//   · a claim (writer or owner) lives `writer.lease_min` past the latest progress signal in `writer.progress`
//   · a parked (`work block`) cell comes back only on an answer about it (`block.resolve_on`)
//   · WORK-NEXT-CURRENT-BOARD-FIRST — the boards a pull walks: the working board, then up to `fallthrough.next_boards`
//     later SCHEDULED boards in version order (release schedule rows = the ledger · an unscheduled archive board is
//     never walked) — the next one only when every earlier one has 0 claimable ({@link pullBoards})
// 세 얼굴: 관측 = the policy file ⊕ `livePullPolicy().error` when unreadable · 판단 근거 = rules only (no LLM) · 수복과
// 인계 = an unreadable file is the pre-policy board ({@link legacyPullPolicy} — what the code did before this file), the
// reader's error names it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prNamesCell } from '../../steward/space/cell-wait.js';
import { blockState } from '../../steward/space/cell-block.js';
import { compareBoardVersions, isBoardVersion } from '../../release-loop/current-board.js';
import { deadlineRule, judgePinWith } from '../pin-liveness/index.js';
import { cellLeaseSpec, workBlockSpec, type CellLeaseFacts, type WorkBlockFacts } from '../pin-liveness/kinds.js';
import { livePullPolicy } from './policy.js';
import type { BlockClock, ProgressSignal, PullPolicy } from './policy.js';
import { isRepairTargetRef, loadRepairYieldPolicy } from './repair-cells.js';
export { fixtureMarkerMatch, legacyPullPolicy, livePullPolicy, loadPullPolicy, parsePullPolicy, pullPolicyPath, type BlockClock, type BlockResolve, type FixtureMarkers, type ProgressSignal, type PullPolicy } from './policy.js';
export { isSupervisorSeat, missingRequires, offPoolLane, parseOwnershipPolicy, requiresOf, type OwnershipPolicy } from './ownership.js';
export { competingWriters, handLeaseWhy, isRepairTargetRef, loadRepairYieldPolicy, parseRepairYieldPolicy, repairLeaseWhy, repairTargetPr, type RepairYieldPolicy } from './repair-cells.js';

/** BLOCK-CHURN-AT-DOOR ④ — where a case owned by `owner` climbs: the first ladder rung that is not the owner itself (a block
 *  awaiting OP is owned by OP — «climb to OP» was a dead end). Undefined = no rung above the owner (no climb mail). */
export function climbTarget(owner: string, ladder: readonly string[]): string | undefined {
  const me = owner.trim().toUpperCase();
  return ladder.map((s) => s.trim().toUpperCase()).find((s) => s && s !== me);
}
export type BlockClockStage = 'fresh' | 'unanswered' | 'released';

/** WORK-BLOCK-CLOCK — where an open block stands on the clock: `answered` blocks are never on it (the reply rule decides) ·
 *  fresh = younger than answer_min · unanswered = past answer_min (a case · climbs at escalate_min) · released = past
 *  release_min (the block no longer holds the cell). No clock / unreadable time = fresh. */
export function blockClockStage(blockAtIso: string, nowMs: number, answered: boolean, clock: BlockClock | null): BlockClockStage {
  if (answered || !clock) return 'fresh';
  const at = Date.parse(blockAtIso);
  if (!Number.isFinite(at) || !Number.isFinite(nowMs) || at > nowMs) return 'fresh';
  // PIN-LIVENESS-ONE — the block is a pin of the shared kit (kit/pin-liveness/kinds workBlockSpec); the clock keeps its own minutes.
  const pin: WorkBlockFacts = { cell: '', on: '', blockedMs: at, answered: false, ownerTouchMs: null };
  const past = (min: number): boolean => judgePinWith(pin, workBlockSpec, deadlineRule(min), nowMs).state === 'suspect';
  if (past(clock.releaseMin)) return 'released';
  return past(clock.answerMin) ? 'unanswered' : 'fresh';
}

/** WORK-BLOCK-KIND — a block kind the policy refuses (a return, not a wait) → the guide line; undefined = the kind may block. */
export function blockKindRefusal(kind: string, cellId: string, p: Pick<PullPolicy, 'blockKinds' | 'blockRefuseKinds'>): string | undefined {
  if (p.blockKinds.length && !p.blockKinds.includes(kind)) return `work block: unknown --kind ${kind} (kinds: ${p.blockKinds.join(' · ')})`;
  if (!p.blockRefuseKinds.includes(kind)) return undefined;
  return `work block: --kind ${kind} is a return, not a wait — run \`eln work release ${cellId}\` (the cell goes back to the board) and then \`eln work next\` · block only waits on another seat's answer`;
}

// ── pure rules ─────────────────────────────────────────────────────────────────────────────────

/** WORK-NEXT-CURRENT-BOARD-FIRST — the boards one pull walks, in order: `working` first, then the next `nextBoards`
 *  scheduled boards after it (numeric version order · bare x.y.z only · duplicates once). `scheduled` = the release
 *  schedule rows' versions (the ledger) — a board with no schedule row (an archive board) is never in it. */
export function pullBoards(working: string, scheduled: readonly string[], nextBoards: number): string[] {
  const later = [...new Set(scheduled.map((v) => v.trim()))].filter((v) => isBoardVersion(v) && (!isBoardVersion(working) || compareBoardVersions(v, working) > 0))
    .sort(compareBoardVersions);
  return [working, ...(isBoardVersion(working) ? later.slice(0, Math.max(0, Math.floor(nextBoards))) : [])];
}

/** OP-PULL-HINT (WORK-NEXT-HINTED-COORD-CELL-PULL) — a planner / DSP hint counts only before its `until` (an unparsable `until` = expired). */
export function freshPullHint<H extends { readonly until: string }>(hint: H | undefined, nowMs: number): H | undefined {
  return hint && Date.parse(hint.until) > nowMs ? hint : undefined;
}

/**
 * WORK-NEXT-ALL-ACTIVE-VERSIONS ② (0.4.3 · OP quick-surgery 12-01 policy a «조율자 몫 칸은 손이 붙지 않은 채 N분이면 풀로 ·
 * 설계·정책 칸만 조율자가 쥔다») — is a coordinator-held cell still inside the coordinator's own hold? Only when the
 * coordinator itself made the cell's last change (`updatedBy` = the owner, compared through `canon` — registry aliases)
 * less than `coordinator_hold_min` ago. A cell a hand released, an old cell, or a hold of 0 = not held: the pool may lend
 * it (writer · the coordinator stays owner). Design / policy cells (dispatchKind decision · umbrella) never reach the pool
 * at all — the door's never_dispatch_kinds, not this rule.
 */
export function inCoordinatorHold(cell: { readonly updatedAt: string; readonly updatedBy?: string }, owner: string, nowMs: number, p: Pick<PullPolicy, 'coordinatorHoldMin'>,
  canon: (seat: string) => string = (s) => s.trim().toUpperCase()): boolean {
  const min = p.coordinatorHoldMin ?? 0;
  if (!(min > 0) || !cell.updatedBy?.trim()) return false;
  let by: string;
  try { by = canon(cell.updatedBy.split('/')[0]!); } catch { return false; }
  if (by !== owner) return false;
  const at = Date.parse(cell.updatedAt);
  return Number.isFinite(at) && nowMs < at + min * 60_000;
}

/** A seat at one of these ladder depths holds cells as the board (HQ ⊕ space coordinators by default). */
export const hasCoordinatorAuthority = (depth: number, p: PullPolicy): boolean => p.coordinatorDepths.includes(depth);

export type PullClass = 'roster' | 'reserve' | 'never';
/** What the class reads off a cell: the native reserve field ⊕ the evidence (or its first line) for the markers. */
export interface PullSubject { readonly reserve?: boolean; readonly evidence?: string; readonly evidenceHead?: string }
/** never (evidence «[WIP 잔류 …]») → reserve (native `reserve: true`, else the LEGACY evidence marker «[예비 …]» — remove
 *  that fallback once the board is migrated) → roster. Priority plays no part: a P2 cell without a marker is roster.
 *  A bare string is read as the evidence (the pre-field call shape). */
export function pullClass(cell: PullSubject | string | undefined, p: PullPolicy): PullClass {
  const subject: PullSubject = typeof cell === 'object' && cell !== null ? cell : { evidence: cell };
  const head = (subject.evidence ?? subject.evidenceHead ?? '').trimStart().split('\n')[0] ?? '';
  if (p.neverMarkers.some((m) => head.startsWith(m))) return 'never';
  if (subject.reserve === true) return 'reserve';
  if (p.reserveMarkers.some((m) => head.startsWith(m))) return 'reserve';
  return 'roster';
}

/** Index in `order.priorities`; a cell without one (or with another) ranks after all of them. */
export const priorityRankOf = (priority: string | undefined, p: PullPolicy): number => {
  const i = p.priorities.indexOf(priority ?? '');
  return i < 0 ? p.priorities.length : i;
};

/** ROSTER-SUPPLY-FOLLOW-RANK — roster class for the pull: a roster-class cell, or a reserve cell OP ranked (or a ranked cell's open
 *  predecessor lifted onto the rank · kit/work-pull/roster-lift) — the rank is OP saying «this one is needed». «[WIP 잔류 …]» never. */
export function rosterClass(c: PullSubject & { readonly id: string }, p: PullPolicy, rank?: RosterRankLike): boolean {
  const k = pullClass(c, p);
  return k === 'roster' || (k === 'reserve' && Number.isFinite(rosterRankOf(rank, c.id)));
}

/** The shared order key: class (roster before reserve) → roster rank (unranked after ranked) → priority. Consumers add
 *  their own tie-breaks (version · age · id) after it. */
export interface PullKey extends PullSubject { readonly id: string; readonly priority?: string }
/** A roster rank as a Map (in-process) or a plain record (a snapshot that went through JSON — the steward graph persists its
 *  snapshot between nodes, and `JSON.stringify(new Map())` is `{}`: 11-28 03:30Z every R1 tick died on `rank?.get`). */
export type RosterRankLike = ReadonlyMap<string, number> | Readonly<Record<string, number>>;
/** The rank of `id` in either shape; unranked (or a malformed value) → +∞. Never throws. */
export function rosterRankOf(rank: RosterRankLike | undefined | null, id: string): number {
  if (!rank || typeof rank !== 'object') return Number.POSITIVE_INFINITY;
  const v = rank instanceof Map ? rank.get(id) : Object.hasOwn(rank, id) ? (rank as Readonly<Record<string, number>>)[id] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : Number.POSITIVE_INFINITY;
}
/** The JSON-safe form of a rank (what a persisted snapshot carries). */
export const rosterRankRecord = (rank: ReadonlyMap<string, number>): Record<string, number> => Object.fromEntries(rank);

export function comparePull(a: PullKey, b: PullKey, p: PullPolicy, rank?: RosterRankLike): number {
  const cls = (c: PullKey): number => (rosterClass(c, p, rank) ? 0 : 1);
  const r = (c: { id: string }): number => rosterRankOf(rank, c.id);
  const ra = r(a); const rb = r(b);
  return cls(a) - cls(b) || (ra === rb ? 0 : ra < rb ? -1 : 1) || priorityRankOf(a.priority, p) - priorityRankOf(b.priority, p);
}

/** A claim's end: the latest progress signal the policy counts (absent signals are skipped) + `writer.lease_min`. */
export function claimUntilMs(signals: Partial<Record<ProgressSignal, number | undefined>>, p: PullPolicy): number {
  const stamps = p.progress.map((s) => signals[s]).filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
  return (stamps.length ? Math.max(...stamps) : 0) + p.writerLeaseMin * 60_000;
}

/**
 * The live writer of a coordinator-held cell, else undefined: now ≤ the latest progress signal the policy counts (claim ·
 * the cell changed by the writer — or by an unknown hand · the writer's activity · an open PR naming the cell) + lease.
 * One rule for `eln work next`, the steward snapshot and OP's table (each passes what it can see).
 */
export function liveWriter(cell: { readonly status: string; readonly updatedAt: string; readonly updatedBy?: string; readonly writer?: { readonly seat: string; readonly at: string } },
  seen: { nowMs: number; activityMs?: number; prUpdatedMs?: number }, p: PullPolicy): string | undefined {
  const seat = cell.writer?.seat?.trim().toUpperCase();
  if (!seat || cell.status !== 'yellow') return undefined;
  const by = cell.updatedBy?.trim().toUpperCase();
  const signals = { claim: Date.parse(cell.writer!.at), 'cell-change': by === undefined || by === seat ? Date.parse(cell.updatedAt) : undefined,
    activity: seen.activityMs, 'pr-update': seen.prUpdatedMs };
  return leaseLive(seat, signals, seen.nowMs, p) ? seat : undefined;
}

/**
 * PIN-LIVENESS-ONE — a writer's lease is a pin of the shared kit (kit/pin-liveness/kinds cellLeaseSpec); the policy keeps its
 * own minutes (`writer.lease_min` → {@link deadlineRule} strict).
 * S: `liveWriter` held its own «still alive?» arithmetic (latest counted stamp + lease ≥ now) — a private rule beside the kit.
 * C: the boundary must not move: live while idle ≤ lease (until = now is live) · dead strictly after.
 * Q: can the lease be judged by the kit without moving a single boundary?
 * A: yes — only the signals `p.progress` counts become evidence (an uncounted or unreadable signal = null = no evidence) ·
 *    idle = now − freshest stamp (a future stamp = idle 0 = live, as `until > now` was) · suspect strictly after lease_min ·
 *    no evidence (unknown) = not live. A non-finite `nowMs` keeps the previous arithmetic ({@link claimUntilMs}).
 * 세 얼굴: 관측 = the PinVerdict (state · idle min · basis = the freshest counted signal) / 판단 근거 = `writer.lease_min` ⊕
 *          `writer.progress` ⊕ the stamps only / 수복과 인계 = a dead lease goes back to the pull (the existing door · kinds
 *          planCellLease `lease-return`) — this helper only judges.
 */
export function leaseLive(seat: string, signals: Partial<Record<ProgressSignal, number | undefined>>, nowMs: number, p: PullPolicy): boolean {
  if (!Number.isFinite(nowMs)) return claimUntilMs(signals, p) >= nowMs;
  const at = (s: ProgressSignal): number | null => { const t = signals[s]; return p.progress.includes(s) && typeof t === 'number' && Number.isFinite(t) ? t : null; };
  const pin: CellLeaseFacts = { cell: '', seat, claimMs: at('claim'), cellChangeMs: at('cell-change'), activityMs: at('activity'), prUpdatedMs: at('pr-update'), closed: false };
  return judgePinWith(pin, cellLeaseSpec, deadlineRule(p.writerLeaseMin, { strict: true }), nowMs).state === 'live';
}

/** A recent open PR explicitly declares its cell. Drafts count; title/branch mentions do not.
 * Callers supply the open-only GitHub snapshot, not merged/closed PRs. */
export function recentDeclaredPr(cellId: string, prs: readonly { body?: string; updatedAt: string }[], nowMs: number, p: PullPolicy): boolean {
  if (!p.progress.includes('pr-update')) return false;
  return prs.some((pr) => {
    const t = Date.parse(pr.updatedAt);
    if (!Number.isFinite(t) || t > nowMs || nowMs - t > p.writerLeaseMin * 60_000) return false;
    return declaresCell(pr.body, cellId);
  });
}

// ── ASSIGN-SINGLE-WRITER-AT-DOOR (0.3.40 P0 · Claude OP 11-29) ─────────────────────────────────────────────
// S (fed snapshot 11-29 05:4x KST): 9 hands blocked on one cell («CX-1 기존 단일 writer · 인계 확인 중»), 3 on another, 19 on a
// third — RELEASE-DEV-BUMP-NODE went to 9 hands in 8 h: each was handed the cell by a door («[행정관 · OP] stalled-from:OP»,
// «work next · lease expired»), found the single writer, ran `eln work block --on <writer>` and waited; the block put the cell
// back on the coordinator's board and the next tick handed it to the next idle hand.
// C: the «one writer» rule lived only in the hand (WIP-1 · «중복 writer 금지») — after the door.
// A: one rule every door reads before it offers a cell to `seat`: {@link writerHold}. A held cell is not offered; the door
//    takes the next READY cell. Facts (rules only, no prose): the writer event's lease (writer.lease_min) · an open
//    `work block` the awaited seat has not answered (the hand that parked it named the seat it waits on) · an open PR naming
//    the cell from another seat, updated within door.open_pr_hold_min.
export type WriterHoldSignal = 'writer' | 'block' | 'open-pr';
export interface WriterHold { readonly holder: string; readonly signal: WriterHoldSignal; readonly ref: string }
/** A `work block` row as a door sees it: `state` = cell-block.ts blockState for the asking seat. */
export interface DoorBlock { readonly on: string; readonly by: string; readonly state: 'blocked' | 'reoffer' | 'reserved' | 'ready' }
/** An open block row a door reads (cell-blocks.jsonl ⊕ the answer time ⊕ BLOCK-CHURN-AT-DOOR ③ «no re-offer»: a re-block). */
export interface DoorBlockRow { readonly on: string; readonly by: string; readonly at: string; readonly answeredAtMs?: number; readonly noReoffer?: boolean }
export interface DoorPr { readonly number: number; readonly title: string; readonly branch: string; readonly body?: string; readonly updatedAt: string; readonly author?: string | null }

/** The PR body names `cellId` on a «칸: <ID>» line (the declared-cell rule every door reads). */
export const declaresCell = (body: string | undefined, cellId: string): boolean => !!body?.includes('칸') && body.split(/\r?\n/).some((line) => {
  const match = /^\s*칸\s*:\s*`?([A-Za-z0-9][A-Za-z0-9_-]*)`?\s*$/u.exec(line);
  return match?.[1]?.toUpperCase() === cellId.toUpperCase();
});

/** The open PR from another seat that holds `cellId` against `seat` (names it · author known · updated within the hold). */
export function openPrHolder(cellId: string, seat: string, prs: readonly DoorPr[], nowMs: number, p: PullPolicy): WriterHold | undefined {
  const me = seat.trim().toUpperCase();
  for (const pr of prs) {
    const author = pr.author?.trim().toUpperCase();
    if (!author || author === me) continue;
    const t = Date.parse(pr.updatedAt);
    if (!Number.isFinite(t) || nowMs - t > p.doorPrHoldMin * 60_000) continue;
    // LAND-REPAIR-HAND-POOL — the PR under repair is the repair cell's subject, never a competing writer of it.
    if (isRepairTargetRef(cellId, pr.number, loadRepairYieldPolicy())) continue;
    if (prNamesCell(pr, cellId) || declaresCell(pr.body, cellId)) return { holder: author, signal: 'open-pr', ref: `#${pr.number}` };
  }
  return undefined;
}

/**
 * Who already writes this cell, if anyone but `seat` — undefined = the door may offer it. One rule for `eln work next` ·
 * DSP's claim-for (it claims through work next) · the space steward R1 · `eln seat assign` (each passes what it
 * can see: an absent fact is no hold). `seat` '' = «any hand» (a cell-level filter before a hand is chosen).
 */
export function writerHold(cell: { readonly id: string }, seat: string, facts: { nowMs: number; liveWriter?: string; block?: DoorBlock; prs?: readonly DoorPr[] }, p: PullPolicy): WriterHold | undefined {
  const me = seat.trim().toUpperCase();
  const w = facts.liveWriter?.trim().toUpperCase();
  if (w && w !== me) return { holder: w, signal: 'writer', ref: `writer:${w}` };
  const b = facts.block;
  if (b) {
    const on = b.on.trim().toUpperCase();
    // Not answered yet: the cell waits on `on` (the hand that parked it named it) — only that seat may take it.
    if (b.state === 'blocked' && on !== me) return { holder: on, signal: 'block', ref: `blocked-on:${on} by ${b.by.toUpperCase()}` };
    // Answered, inside the re-offer grace: the hand that parked it gets it back first.
    if (b.state === 'reserved') return { holder: b.by.toUpperCase(), signal: 'block', ref: `reoffer:${b.by.toUpperCase()}` };
  }
  return facts.prs?.length ? openPrHolder(cell.id, me, facts.prs, facts.nowMs, p) : undefined;
}

/** An open `work block` row (cell-blocks.jsonl ⊕ when the awaited seat answered) as `seat` sees it at the door. */
export function doorBlockOf(row: DoorBlockRow, cellId: string, seat: string, nowMs: number): DoorBlock {
  return { on: row.on, by: row.by, state: blockState({ op: 'block', at: row.at, version: '', cell: cellId, by: row.by, on: row.on }, seat, row.answeredAtMs, nowMs, { noReoffer: row.noReoffer === true }) };
}

/** {@link writerHold} over a steward snapshot's plain data (open blocks by cell · open PRs · the PR author rule): the space
 *  steward R1 and the HQ shadow plan read the same. `authorOf` = the PR's author seat (branch prefix) or null. */
export function snapshotWriterHold(snap: { readonly nowMs: number; readonly blocks?: Readonly<Record<string, DoorBlockRow>>; readonly prs: readonly DoorPr[] },
  cell: { readonly id: string }, seat: string, input: { authorOf: (branch: string) => string | null; liveWriter?: string }, p: PullPolicy): WriterHold | undefined {
  const row = snap.blocks?.[cell.id];
  const prs = snap.prs.map((pr) => ({ ...pr, author: input.authorOf(pr.branch) }));
  return writerHold(cell, seat, { nowMs: snap.nowMs, ...(input.liveWriter ? { liveWriter: input.liveWriter } : {}), ...(row ? { block: doorBlockOf(row, cell.id, seat, snap.nowMs) } : {}), prs }, p);
}

/** One record line for a door's refusals: `CELL→HOLDER(signal ref)` × N (≤ cap, then +rest). */
export function holdLine(rows: readonly { readonly cell: string; readonly hold: WriterHold }[], cap = 10): string {
  const head = rows.slice(0, cap).map((r) => `${r.cell}→${r.hold.holder}(${r.hold.signal} ${r.hold.ref})`).join(' · ');
  return rows.length > cap ? `${head} · +${rows.length - cap}` : head;
}

// ── roster ledger — OP's roster rank (`eln work roster`) ─────────────────────────────────────────────
// A small ledger OP rewrites when it sets a version's roster (ROSTER-<v>.md «로스터 N»): cell ids in rank order. Absent /
// another version / unreadable = no rank (roster cells order by priority).
export const rosterPath = (root: string): string => join(root, 'steward', 'roster.json');
export interface RosterLedger { readonly version: string; readonly cells: readonly string[]; readonly at?: string; readonly by?: string; readonly rows?: readonly RosterLedger[] }

export function readRoster(root: string): RosterLedger | undefined {
  try {
    const path = rosterPath(root);
    if (!existsSync(path)) return undefined;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown; cells?: unknown; at?: unknown; by?: unknown };
    if (typeof raw.version !== 'string' || !Array.isArray(raw.cells)) return undefined;
    return { version: raw.version, cells: raw.cells.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()),
      ...(typeof raw.at === 'string' ? { at: raw.at } : {}), ...(typeof raw.by === 'string' ? { by: raw.by } : {}),
      ...(Array.isArray((raw as { rows?: unknown }).rows) ? { rows: ((raw as { rows: unknown[] }).rows).filter((r): r is RosterLedger => !!r && typeof r === 'object' && typeof (r as RosterLedger).version === 'string' && Array.isArray((r as RosterLedger).cells)).map(r => ({ version: r.version, cells: r.cells.filter((c): c is string => typeof c === 'string' && !!c.trim()).map(c => c.trim()), ...(typeof r.at === 'string' ? { at: r.at } : {}), ...(typeof r.by === 'string' ? { by: r.by } : {}) })) } : {}) };
  } catch { return undefined; }
}

/** OP's newest list for another board, while it still counts (work-pull.yaml roster.carry_days). The cut moves unfinished cells to the
 *  next board and the order was left behind (12-24 04:00: 1,400 ranked cells would have moved without it). */
function carriedCells(rows: readonly RosterLedger[], version: string, nowMs: number): readonly string[] {
  const days = livePullPolicy().policy.roster?.carryDays ?? 0;
  const at = (r: RosterLedger): number => Date.parse(r.at ?? '');
  const counts = (age: number): boolean => age >= 0 && age < days * 86_400_000;   // a row dated ahead of the clock never counts
  return rows.filter(r => r.version !== version && r.by !== 'BRD' && counts(nowMs - at(r))).sort((a, b) => at(b) - at(a))[0]?.cells ?? [];
}

/** cell id → rank (0 = first) for `version`, or undefined. OP's own list for the board is the order. Without one, OP's newest list for
 *  another board comes first and BRD's list for this board after it. */
export function rosterRank(ledger: RosterLedger | undefined, version: string, nowMs = Date.now()): Map<string, number> | undefined {
  if (!ledger) return undefined;
  const rows = [ledger, ...ledger.rows ?? []], selected = rows.find(r => r.version === version && r.cells.length);
  // BRD stores the reserve tail for accounting. Only main gets the explicit OP rank override.
  const cells = selected && selected.by !== 'BRD' ? selected.cells
    : [...carriedCells(rows, version, nowMs), ...(selected?.cells.slice(0, livePullPolicy().policy.roster?.main) ?? [])];
  if (!cells.length) return undefined;
  const out = new Map<string, number>();
  for (const id of cells) if (!out.has(id)) out.set(id, out.size);
  return out;
}

export function writeRoster(root: string, row: { version: string; cells: readonly string[]; by: string; nowMs: number }): RosterLedger {
  const ledger: RosterLedger = { version: row.version, cells: [...new Set(row.cells.map((c) => c.trim()).filter(Boolean))], at: new Date(row.nowMs).toISOString(), by: row.by.toUpperCase() };
  const path = rosterPath(root);
  mkdirSync(join(root, 'steward'), { recursive: true });
  const previous = readRoster(root);
  const rows = previous ? [previous, ...(previous.rows ?? [])].filter(r => r.version !== ledger.version).map(({ version, cells, at, by }) => ({ version, cells, ...(at ? { at } : {}), ...(by ? { by } : {}) })) : [];
  writeFileSync(`${path}.tmp`, `${JSON.stringify(rows.length ? { ...ledger, rows } : ledger)}\n`);
  renameSync(`${path}.tmp`, path);
  return ledger;
}

/** Promote a prepared version without changing its authored rank or metadata. */
export function activateRoster(root: string, version: string): boolean {
  const ledger = readRoster(root);
  if (!ledger || ledger.version === version) return !!ledger && ledger.version === version;
  const selected = ledger.rows?.find(row => row.version === version);
  if (!selected) return false;
  const rows = [ledger, ...(ledger.rows ?? [])].filter(row => row.version !== version)
    .map(({ version, cells, at, by }) => ({ version, cells, ...(at ? { at } : {}), ...(by ? { by } : {}) }));
  const path = rosterPath(root);
  writeFileSync(`${path}.tmp`, `${JSON.stringify({ ...selected, rows })}\n`);
  renameSync(`${path}.tmp`, path);
  return true;
}

/** RELEASE-ROSTER-NEXT-AUTO E2: rank ids of `version` that are not on its board (moved off) — reported, never blocking; the
 *  rest of the rank still orders work next. An unread board (empty list) names nothing (no false «missing»). */
export function rosterOffBoard(ledger: RosterLedger | undefined, version: string, board: readonly string[]): string[] {
  const own = [ledger, ...ledger?.rows ?? []].find(r => r?.version === version);
  if (!own || !board.length) return [];
  const on = new Set(board);
  return (own.by === 'BRD' ? own.cells.slice(0, livePullPolicy().policy.roster?.main) : own.cells).filter((id) => !on.has(id));
}
