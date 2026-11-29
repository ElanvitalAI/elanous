// kit/steward-hq — 교통 행정관 `steward:hq` (FEDERATION-STEWARDS §5a), LIVE (STEWARDS-LIVE · 대표 11-29 21:0x «쉐도우 하지 말고
// 충분한 시뮬 월드 테스트 통과 뒤 바로 실전» · 21:5x «그림자는 만들지 마세요»). Was src/steward/space/hq-shadow.ts — the shadow
// ledger, the replay, the agreement report and the «live after 90 %» gate are deleted; the planner moved here (plugin-first:
// shared pieces live in src/kit).
//
// S: the space steward is ONE graph (graphs/steward/space.yaml · R0–R6·X) with an instance per coordinator scope
//    (`steward:<scope>`). Its HQ instance recorded «would have paired idle hand X → backlog cell Y» rows to a shadow ledger
//    and waited for «shadow 1 h agreement ≥ 90 %» (11-29 10:3x–11:3x: 29 %, 7 would-pairs, OP's tab assigned 8 by hand).
// C: a ledger nobody acts on is a watcher. The pairs are rules over the same snapshot live R1 reads; what a pair must not
//    re-judge (WIP 1 · own open PR · block clock · writer · area · board walk) is the doors' job.
// A: 세 얼굴 —
//   관측 = HQ R1 rows in `<state>/steward/space/<HQ>/ledger.jsonl` (`assign` · reason `hq-pair:<scope>` · `defer door:<why>`)
//          ⊕ the door's own row in work-next.jsonl ⊕ `eln steward space status`.
//   판단 근거 = rules only (no LLM): free = idle ≥ idle_min ∧ no workable own yellow cell (WIP 1) ∧ not waiting on an open ✋ ·
//          backlog = yellow cells of the shared priorities, not waiting: unowned (HQ) · coordinator-held (that scope) ·
//          stalled hand cell (its scope) · best cell first · maker ≠ judge · caps per tick (graphs/policies/steward-hq.yaml).
//   수복과 인계 = each pair calls the ONE claim-for door hand-steward calls (kit/work-pull/claim-for: the shared wake ledger,
//          then `eln work next` — the door picks the cell and swaps it compare-and-set) · a refusal is capacity (defer) ·
//          a throw is an exception row (X → the scope's coordinator through kit/incident).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { cellWaitOf } from '../../steward/space/cell-wait.js';
import { DEFAULT_LIVE_R1, freeHands, isAssignableCell, isRosterCell, judgeCell, judgeSide, knownSeatsOf, authorOfBranch, scopeOf, type CellView, type LiveR1Policy, type Snapshot } from '../../steward/space/model.js';
import { comparePull, legacyPullPolicy, liveWriter, recentDeclaredPr, pullClass, snapshotWriterHold } from '../work-pull/index.js';
import { prNamesCell } from '../../steward/space/cell-wait.js';
import { isPoolSeat } from '../seat-area/index.js';

export interface HqPolicy {
  /** live = HQ R1 pairs free hands across scopes through the claim-for door · off = no HQ pairs (the scope R1 still runs). */
  readonly mode: 'live' | 'off';
  readonly caps: { readonly assign: number; readonly pregate: number; readonly judge: number };
  readonly idleMin: number;
  /** Pre-policy fallback: a live snapshot's `pull` (graphs/policies/work-pull.yaml order.priorities · shared with `eln work
   *  next` and OP's table) wins; this list serves snapshots without it. */
  readonly priorities?: readonly string[];
  readonly stallMin: number;
  /** STEWARD-HQ-LIVE-ALIGN — the live R1 numbers (every scope) · absent block = {@link DEFAULT_LIVE_R1}. */
  readonly live?: LiveR1Policy;
}

export const hqPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'steward-hq.yaml');

const nonNeg = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`steward-hq policy: ${key} must be a number ≥ 0`);
  return v;
};

export function parseHqPolicy(text: string): HqPolicy {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('steward-hq policy: not a mapping');
  const mode = raw.mode;
  if (mode !== 'live' && mode !== 'off') throw new Error(`steward-hq policy: mode must be live|off (got ${String(mode)})`);
  const caps = (raw.caps ?? {}) as Record<string, unknown>;
  const pr = raw.priorities;
  if (pr !== undefined && (!Array.isArray(pr) || !pr.length || pr.some((p) => typeof p !== 'string'))) throw new Error('steward-hq policy: priorities must be a list of strings');
  const live = parseLiveR1(raw.live);
  return {
    mode,
    caps: { assign: nonNeg(caps.assign, 'caps.assign'), pregate: nonNeg(caps.pregate, 'caps.pregate'), judge: nonNeg(caps.judge, 'caps.judge') },
    idleMin: nonNeg(raw.idle_min, 'idle_min'), ...(pr !== undefined ? { priorities: pr as string[] } : {}), stallMin: nonNeg(raw.stall_min, 'stall_min'), live,
  };
}

/** The `live:` block — a missing key = its default; a wrong type throws (the policy file is wrong, say so). */
export function parseLiveR1(raw: unknown): LiveR1Policy {
  if (raw === undefined || raw === null) return DEFAULT_LIVE_R1;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('steward-hq policy: live must be a mapping');
  const r = raw as Record<string, unknown>;
  const bool = (key: string, fallback: boolean): boolean => {
    if (r[key] === undefined) return fallback;
    if (typeof r[key] !== 'boolean') throw new Error(`steward-hq policy: live.${key} must be true|false`);
    return r[key] as boolean;
  };
  const markers = r.not_roster_markers;
  if (markers !== undefined && (!Array.isArray(markers) || markers.some((m) => typeof m !== 'string' || !m.trim()))) throw new Error('steward-hq policy: live.not_roster_markers must be a list of strings');
  return {
    idleMin: r.idle_min === undefined ? DEFAULT_LIVE_R1.idleMin : nonNeg(r.idle_min, 'live.idle_min'),
    rosterStallExempt: bool('roster_stall_exempt', DEFAULT_LIVE_R1.rosterStallExempt),
    directLend: bool('direct_lend', DEFAULT_LIVE_R1.directLend),
    notRosterMarkers: markers === undefined ? DEFAULT_LIVE_R1.notRosterMarkers : (markers as string[]),
  };
}

/** The live tick's read: the shipped policy's `live` block, else the defaults (fail-open — R1 never stops on a bad file). */
export function loadLiveR1Policy(path = hqPolicyPath()): { policy: LiveR1Policy; source: 'yaml' | 'default'; error?: string } {
  try { return { policy: loadHqPolicy(path).live ?? DEFAULT_LIVE_R1, source: 'yaml' }; } catch (error) { return { policy: DEFAULT_LIVE_R1, source: 'default', error: String(error).slice(0, 200) }; }
}

export function loadHqPolicy(path = hqPolicyPath()): HqPolicy {
  if (!existsSync(path)) throw new Error(`steward-hq policy missing: ${path}`);
  return parseHqPolicy(readFileSync(path, 'utf8'));
}

// ── plan (pure) ────────────────────────────────────────────────────────────────────────────────

export interface HqPair { readonly hand: string; readonly from: string; readonly cell: string; readonly to: string; readonly priority?: string; readonly side: 'maker' | 'judge'; readonly idleMin: number }
/** One HQ R1 plan: the pairs to send through the claim-for door ⊕ the counts the rollup reads. */
export interface HqPlan {
  readonly at: string; readonly runId: string; readonly hq: string;
  /** Idle hands (idle ≥ idle_min) · of them free (no workable own cell · not waiting on ✋ · not busy this run). */
  readonly idle: number; readonly free: number;
  /** Pairs inside the hand's home scope · free hands with no same-side backlog · over the cap. */
  readonly inScope: number; readonly noCell: number; readonly overCap: number;
  readonly pairs: readonly HqPair[];
  /** Backlog per scope · cell → scope. */
  readonly backlog: Readonly<Record<string, number>>;
  readonly cellScope: Readonly<Record<string, string>>;
  readonly version?: string;
  /** Declared hands with no live pane — never paired. */
  readonly noPane?: readonly string[];
  /** STEWARD-READY-LANES — yellow lane-a cells (JUD signs) this tick saw: never paired. */
  readonly judgeLane?: readonly string[];
}

/** Seats and cells this run already acted on (scope R1 assign / wake / nudge) — HQ never pairs them again. */
export interface HqExclude { readonly seats?: ReadonlySet<string>; readonly cells?: ReadonlySet<string> }

const UNOWNED = (owner: string | undefined): boolean => !owner || owner === '-' || owner.toLowerCase() === 'none';
const ownerSeat = (owner: string | undefined): string => (owner ?? '').split('/')[0]!.trim().toUpperCase();
const MIN = 60_000;

export function planHqPairs(snap: Snapshot, policy: HqPolicy, meta: { at: string; runId: string }, exclude: HqExclude = {}): HqPlan {
  const isHand = (seat: string): boolean => seat !== snap.hq && !snap.coordinators.includes(seat);
  // WORK-PULL-REACHES-ROSTER — ONE order with `eln work next` and OP's table: the snapshot's pull policy (work-pull.yaml ·
  // roster class → roster rank → priority), else the pre-policy file's priorities.
  const pull = snap.pull;
  const priorities = pull?.policy.priorities ?? policy.priorities ?? legacyPullPolicy().priorities;
  const rank = (p: string | undefined): number => { const i = priorities.indexOf(p ?? ''); return i < 0 ? 99 : i; };
  const order = (a: CellView, b: CellView): number => (pull ? comparePull(a, b, pull.policy, pull.rosterRank) : rank(a.priority) - rank(b.priority))
    || Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || a.id.localeCompare(b.id);
  const working = new Set(snap.seats.filter((s) => s.activity === 'working').map((s) => s.seat));
  const workable = (c: CellView): boolean => c.status === 'yellow' && !cellWaitOf(c.id, snap);
  const r1 = policy.live ?? DEFAULT_LIVE_R1;
  // The same live-writer rule as model.ts / `eln work next` (kit/work-pull liveWriter · activity clock ⊕ PRs).
  const writing = (c: CellView): boolean => {
    const seat = c.writer?.seat?.trim().toUpperCase();
    if (!seat || !pull) return false;
    const view = snap.seats.find((s) => s.seat === seat);
    const activityMs = view?.lastActiveMs ?? (view?.activity === 'working' ? snap.nowMs : view?.activity === 'idle' && view.idleForMs !== null ? snap.nowMs - view.idleForMs : undefined);
    const prs = snap.prs.filter((pr) => prNamesCell(pr, c.id)).map((pr) => Date.parse(pr.updatedAt)).filter((t) => Number.isFinite(t));
    return liveWriter(c, { nowMs: snap.nowMs, ...(activityMs !== undefined ? { activityMs } : {}), ...(prs.length ? { prUpdatedMs: Math.max(...prs) } : {}) }, pull.policy) !== undefined;
  };
  const rosterOf = (c: CellView): boolean => (pull ? pullClass(c.evidenceHead, pull.policy) === 'roster' : isRosterCell(c, r1.notRosterMarkers));

  const known = knownSeatsOf(snap);
  const cellScope: Record<string, string> = {};
  const backlogCells: CellView[] = [];
  const judgeLane = snap.cells.filter((c) => c.status === 'yellow' && cellWaitOf(c.id, snap) === 'awaiting-judge').map((c) => c.id).sort();
  for (const c of snap.cells) {
    if (!workable(c) || !isAssignableCell(c) || !priorities.includes(c.priority ?? '')) continue;
    // A cell a hand is live-writing is that hand's · «[WIP 잔류 …]» is never paired.
    if (pull && (pullClass(c.evidenceHead, pull.policy) === 'never' || writing(c) || recentDeclaredPr(c.id, snap.prs, snap.nowMs, pull.policy))) continue;
    // ASSIGN-SINGLE-WRITER-AT-DOOR — the same door rule as live R1 (an open block · an open PR from another seat · the writer).
    if (snapshotWriterHold(snap, c, '', { authorOf: (branch) => authorOfBranch(branch, known) }, pull?.policy ?? legacyPullPolicy())) continue;
    let scope: string | null = null;
    if (UNOWNED(c.owner)) scope = snap.hq;
    else {
      const owner = ownerSeat(c.owner);
      // Same rule as live R1 (movableCells): a coordinator's roster cell at once · its reserve / WIP-leftover cell on the clock.
      if (!isHand(owner)) { if ((r1.rosterStallExempt && rosterOf(c)) || snap.nowMs - Date.parse(c.updatedAt) >= policy.stallMin * MIN) scope = scopeOf(snap, owner); }
      else if (!working.has(owner) && snap.nowMs - Date.parse(c.updatedAt) >= policy.stallMin * MIN) scope = scopeOf(snap, owner);
    }
    if (scope === null) continue;
    cellScope[c.id] = scope;
    backlogCells.push(c);
  }
  backlogCells.sort(order);
  const backlog: Record<string, number> = {};
  for (const id of Object.keys(cellScope)) backlog[cellScope[id]!] = (backlog[cellScope[id]!] ?? 0) + 1;

  const idleHands = snap.seats
    .filter((s) => isHand(s.seat) && s.activity === 'idle' && s.idleForMs !== null && s.idleForMs >= policy.idleMin * MIN)
    .sort((a, b) => (b.idleForMs ?? 0) - (a.idleForMs ?? 0) || a.seat.localeCompare(b.seat));
  const freeSet = new Set(freeHands(snap, policy.idleMin).map((s) => s.seat));
  // Pool hands only (seat-roles.yaml `pool` · 11-29 10:40–11:30Z the shadow paired ADMIN — «never a pool hand» — 5 of 7 rows)
  // and never a seat this run already assigned / woke / nudged (the scope R1 · one supervisor per hand per tick).
  const pool = (seat: string): boolean => { if (!snap.seatRoles) return true; try { return isPoolSeat(seat, snap.seatRoles); } catch { return true; } };
  const free = idleHands.filter((s) => freeSet.has(s.seat) && pool(s.seat) && !exclude.seats?.has(s.seat));

  const taken = new Set<string>();
  const left = { assign: policy.caps.assign, judge: policy.caps.judge };
  const pairs: HqPair[] = [];
  let inScope = 0; let noCell = 0; let overCap = 0;
  for (const hand of free) {
    const judge = judgeSide(snap, hand.seat);
    const home = scopeOf(snap, hand.seat);
    const fits = (c: CellView): boolean => !taken.has(c.id) && !exclude.cells?.has(c.id) && judgeCell(snap, c) === judge && ownerSeat(c.owner) !== hand.seat;
    // Best backlog cell anywhere (P0 first · oldest). A home-scope cell is the sub-steward's lane — counted `inScope`, still
    // recorded: 11-28 the TC steward (live) wrote no r1 assign in an hour while OP's tab moved TC hands onto HQ cells.
    const cell = backlogCells.find(fits);
    if (!cell) { noCell++; continue; }
    const cap = judge ? 'judge' : 'assign';
    if (left[cap] <= 0) { overCap++; continue; }
    left[cap]--;
    taken.add(cell.id);
    if (cellScope[cell.id] === home) inScope++;
    pairs.push({ hand: hand.seat, from: home, cell: cell.id, to: cellScope[cell.id]!, ...(cell.priority ? { priority: cell.priority } : {}),
      side: judge ? 'judge' : 'maker', idleMin: Math.floor((hand.idleForMs ?? 0) / MIN) });
  }
  return { ...meta, hq: snap.hq, idle: idleHands.length, free: free.length, inScope, noCell, overCap, pairs, backlog, cellScope, ...(snap.version ? { version: snap.version } : {}),
    noPane: snap.seats.filter((s) => s.activity === 'no-pane' && isHand(s.seat)).map((s) => s.seat).sort(),
    ...(judgeLane.length ? { judgeLane } : {}) };
}
