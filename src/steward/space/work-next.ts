// PULL (대표 11-25 17:1x «PULL 이 기본 · PUSH 는 예외») — `eln work next [--scope <space>]`: the calling seat claims the
// top-ranked READY cell of its scope in one compare-and-set, instead of waiting for a coordinator or the 행정관 to push.
//   READY  = yellow · not a decision/umbrella cell · every predecessor green/done · not waiting (cell-wait.ts) · unowned,
//            owned by the scope's own COORDINATOR (a leader-owned cell is the board — rail 30, 11-25 18:2x: 20+28 yellow
//            cells sat on TC/UX/OP unclaimable; the claim keeps «assignedBy: <leader>» in the history reason), or owned by
//            a hand of the same scope whose lease ran out (owner's last activity + 45 min — the steward's reclaim clock).
//   rank   = priority (P0 · P1 · P2 · none) → deadline version → oldest change → id.
//   WIP 1  = counts ACTIVE cells only: a held cell that waits on someone else (JUD verdict · RES receipt · HOLD · train)
//            does not block a claim; a held ACTIVE cell is handed back first (exit 4 = continue your own next cell).
//   empty  = exit 3 («일감 0»).
// WORK-NEXT-SKIP-BLOCKED-COORD-OWNED — unsolicited hand pulls skip open blocks and coordinator ownership.
// The work-next ledger records the skip, and the hand can move to the next pool cell or board.
// Federation hand pool [B] (대표 11-25 «hands move across spaces regardless of home»): after WIP the claim order is
//   (2) P0 / priority-order cells in ANY space, ranked by the OP pulse's `priorityOrder` ledger (index of the first entry
//       that is the cell id or a substring of id/title · unmatched P0 after every match) → version → age → id ·
//   (3) the home space board (as before) · (4) other spaces' boards (borrow: unowned or coordinator-held only).
//   A claim outside the home space is a `pool.lend {from: home, to: cellSpace, seat, cell, via: work-next}` row ⊕ the
//   claim history reason. Maker ≠ judge: JUD-*/REVIEW-* hands claim only judge-space cells and the rest never claim those.
//   A cell with skill tags is skipped by a hand lacking any of them. No home lock — a closed cell frees the hand.
// POOL-PULL-NEEDS-SPEC (0.3.38 P1 · OP 11-27 16:30): with `pull.requireDoneWhen` (graphs/policies/seat-assign.yaml) an
//   unowned cell without a done-when (doneCriterion) is never offered — hands claimed them and asked TC for the KPI
//   contract (hand blocks 10→34). The ledger row carries `skipped: {needs-spec: [...]}`; the board steward lists them to OP.
// Two seats racing for one cell: the ledger write is BEGIN IMMEDIATE and the owner swap checks the owner it ranked on
// (swapOwnerIf); the loser moves to its next candidate. Every call is one row in `<state>/steward/work-next.jsonl`
// — the 행정관 does not wake a hand that pulled since it went idle.
//
// WORK-PULL-REACHES-ROSTER (0.3.39 P0 · audit 11-28 00:47–01:47Z: 149 claims on 54 cells, 0 of the ~37 OP-held roster
//   cells — OP is ladder depth 1 and only depth-2 seats counted as coordinators): the ONE «ready for a hand» policy
//   (graphs/policies/work-pull.yaml · kit/work-pull) —
//   · coordinator authority = `coordinator_depths` of the ladder (HQ ⊕ space coordinators). A cell such a seat holds with
//     no live WRITER is claimable; the claim writes the hand as writer (checklist `writer` event · setWriterIf) and the
//     coordinator stays owner. The writer holds it `writer.lease_min` past its latest progress signal; then it is
//     claimable again, once (the next writer swap names the expired writer it replaces).
//   · order = roster rank (`eln work roster`) → priority (`order.priorities`) → the pool tiers below · reserve cells only
//     when no roster cell is claimable · «[WIP 잔류 …]» cells never.
// WORK-NEXT-CURRENT-BOARD-FIRST (0.3.40 · 대표 11-29 «완결률 우선: 현재 판 먼저, 현재 판이 비었거나 막혔을 때만 다음 판»):
//   11-29 09:4x the 0.3.40 board had claimable 0 while 0.4.1~0.4.11 held hundreds of roster cells → 19 idle hands read
//   «일감 0». kit/work-pull/board-walk.ts workNextAcrossBoards walks the working board, then the next scheduled boards (kit/work-pull
//   pullBoards · policy `fallthrough.next_boards`) — a later board only when every earlier one has 0 claimable · WIP 1
//   holds across the walk (an active own cell on any walked board is continued first) · the result names its board and
//   why («fallthrough: 0.3.40 claimable 0»). `peek` = the same walk with every write stubbed — the federation KPI's
//   idle-with-work asks it (src/fed-state/kpi.ts), so «idle with work» and «일감 0» are one judgment.
// 세 얼굴: 관측 = work-next.jsonl ⊕ checklist history (claim rows, actor = the seat, reason «work next») ·
//          판단 근거 = rank ⊕ lease (rules, no LLM) · 수복과 인계 = a lost race retries the next cell; exit 3 tells the
//          seat «일감 0» so it stops instead of asking.

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { sharedSeatWipCapacity } from '../../seat/wip-writer.js';
import { isJudgeRole } from '../../seat/hand-pool.js';
import { LEASE_MINUTES } from './model.js';
import { handLeaseMinutes, type CellLanes, type CellWait } from './cell-wait.js';
import type { AutoPark } from '../../kit/work-pull/autopark.js';
import { isNeverWork } from '../../kit/stage-ledger/assign.js';
import { comparePull, inCoordinatorHold, isSupervisorSeat, legacyPullPolicy, livePullPolicy, liveWriter, missingRequires, offPoolLane, priorityRankOf, pullClass, rosterClass, type PullPolicy } from '../../kit/work-pull/index.js';
import { cellAreaOf, evaluateStimulus, type StimulusEvaluation } from '../../kit/work-pull/stimulus.js';
import { predecessorsSatisfied } from '../../kit/work-pull/predecessors.js';
import { cellMergedPrNumber, parseRepairPrNumber } from '../../../scripts/release-loop/repair-pr-landed.js';
import { isSeatCoordinator, type SeatRolesPolicy } from '../../kit/seat-area/index.js';
import type { AtomicWipGuard } from '../../release-loop/checklist.js';
import type { ClaimOverlapDecision } from '../../kit/feature-overlap/claim-ops.js';
import { waitingForOrder } from '../../kit/supply-ready/index.js';
import type { BoardCell } from '../../kit/work-pull/board-cell.js';
import { liftRosterRank } from '../../kit/work-pull/roster-lift.js';
import { isRepairLaneCell } from '../../kit/work-pull/claim-freeze.js';

export type { BoardCell } from '../../kit/work-pull/board-cell.js';

export interface WorkNextDiskSnapshot {
  readonly host: string;
  readonly freeMb: number | null;
  readonly minimumFreeMb: number;
  readonly held: boolean;
}

export interface WorkNextDeps {
  /** The requesting hand's host disk facts. Undefined means the host could not be measured. */
  readonly hostDisk?: () => WorkNextDiskSnapshot | undefined;
  readonly now: () => number;
  readonly version: string;
  /** WORK-NEXT-AFTER-CUT — why `version` (release-loop/working-version.ts reason · `explicit` for a --version). Absent = not recorded. */
  readonly versionReason?: string;
  /** WORK-NEXT-AFTER-CUT — the resolver's one line when it moved past the current board (printed by `eln work next`). */
  readonly versionLine?: string;
  readonly cells: () => readonly BoardCell[];
  /** WORK-PULL-CROSS-VERSION-PREDECESSOR: cross-version cell statuses so predecessors green/done on older boards do not block. */
  readonly crossVersionStatus?: () => ReadonlyMap<string, string>;
  /** Active policy restrictions for this hand and optional cell, bound to one request snapshot. */
  readonly restrictionOf?: (hand: string, cell?: string) => { version: string; ids: readonly string[]; error?: string };
  /** seat → its coordinator scope (federation ladder). */
  readonly scopeOf: (seat: string) => string;
  /** HAND-TAB-ONE-CONTRACT — the CALLER's home scope from its seat contract (kit/seat-area/contract.ts workScopeOf: declared
   *  scope · a coordinator = its own board). Absent = scopeOf(seat). Other seats' scopes (cell owners) stay on scopeOf. */
  readonly homeScope?: string;
  /** The seat's last real activity (activity.ts clock); undefined = unknown. */
  readonly lastActiveMs: (seat: string) => number | undefined;
  /** Why a cell waits on someone else (cell-wait.ts) — absent/undefined = active. */
  readonly waitOf?: (cell: BoardCell) => CellWait | null | undefined;
  /** WIP-GUARD-AUTOPARK (cell-wait.ts autoParkOf) — the cell's evidence PR is ready with a same-head green receipt (local
   *  facts only): parked from WIP 1 and named to its owner (TRAIN-MANAGER · JUDGE-BUTLER). Absent/throws = none. */
  readonly parkOf?: (cell: BoardCell) => AutoPark | null | undefined;
  /** WIP-GUARD-AUTOPARK — the caller's own non-active cells on the OTHER walked boards (board-walk.ts) · excluded from the
   *  atomic WIP fence like this board's waiting cells. Absent = none. */
  readonly walkedExcludes?: () => readonly string[];
  readonly swap: (id: string, input: { expectedOwner: string | null; to: string; actor: string; reason: string; wipGuard?: AtomicWipGuard; selfWriter?: boolean }) => { outcome: 'swapped' | 'lost' | 'missing'; wipConflict?: string };
  readonly record?: (row: Record<string, unknown>) => void;
  /** Coordinator seats (ladder depth 2). Absent = only the caller's own scope counts as a coordinator (pre-pool shape). */
  readonly isCoordinator?: (seat: string) => boolean;
  /** Judge side by role (federation.yaml role ⊕ judiciary id ⊕ judiciary coordinator). Absent = {@link isJudgeRole} on the ladder. */
  readonly isJudge?: (seat: string) => boolean;
  /** OP pulse priority list (federation.priorityOrder ledger) — absent/empty = P0 by version then age. */
  readonly priorityOrder?: () => readonly string[];
  /** The hand's skill tags; absent = none (tagged cells are skipped). */
  readonly skillsOf?: (seat: string) => readonly string[] | undefined;
  /** `pool.lend` observation (logs) — the work-next.jsonl row carries it too. */
  readonly lend?: (row: { from: string; to: string; seat: string; cell: string; via: 'work-next' }) => void;
  /** HAND-PULL-ON-BLOCK (cell-block.ts) — a board cell parked as blocked-on:<seat>, as seen by the caller; undefined = no block. */
  readonly blockOf?: (cell: BoardCell) => 'blocked' | 'reoffer' | 'reserved' | 'ready' | undefined;
  /** WORK-BLOCK-CLOCK ③ — the open block row of a cell (awaited seat · the hand that parked it · since); undefined = none. */
  readonly blockInfo?: (cell: BoardCell) => { readonly on: string; readonly by: string; readonly at: string } | undefined;
  /** A claimed cell that was parked by `eln work block` — close its block row (resume). */
  readonly resume?: (cell: BoardCell, seat: string) => void;
  /** PR-DONE: the owner's closing move on its own (waiting) cell — worktree dirty or commits unpushed. null = handed off. */
  readonly prDone?: (cell: BoardCell) => string | null;
  /** OP-PULL-HINT: the seat the OP planner hinted this cell to (fresh hints only). The hinted seat gets it first, other
   *  seats take it only after every unhinted cell — a hint, never a lock. Absent = no hints. */
  readonly hintOf?: (cell: BoardCell) => string | { readonly seat: string; readonly by?: string } | undefined;
  /** POOL-PULL-NEEDS-SPEC: policy `pull.requireDoneWhen` — true = unowned cells without a done-when are skipped. Absent = false. */
  readonly requireDoneWhen?: () => boolean;
  /** STEWARD-READY-LANES — green-triage lanes (lane b: a hand's hold is `holdMin`, not the lease). Absent = none. */
  readonly lanes?: () => CellLanes | undefined;
  /** WORK-PULL-REACHES-ROSTER — graphs/policies/work-pull.yaml. Absent/throws = the pre-policy board. */
  readonly policy?: () => PullPolicy;
  /** OP's roster rank for this version (cell id → 0-based rank). Absent = none (roster cells by priority). */
  readonly rosterRank?: () => ReadonlyMap<string, number> | undefined;
  /** ROSTER-SUPPLY-FOLLOW-RANK — lift a ranked cell's open predecessors to just before it (kit/work-pull/roster-lift). Absent = on ·
   *  false = the pre-lift order (the proof scene's mutation). */
  readonly rosterLift?: boolean;
  /** Writer compare-and-set on a coordinator-held cell (owner stays). Absent = the claim swaps the owner (pre-writer shape). */
  readonly setWriter?: (id: string, input: { expectedOwner: string | null; expectedWriter: string | null; to: string | null; actor: string; reason: string; wipGuard?: AtomicWipGuard }) => { outcome: 'swapped' | 'lost' | 'missing'; wipConflict?: string };
  /** CELL-WRITER-LEASE-LEDGER — record the claim in the nexus lease (seat · worktree · head). A `held` result from another seat loses the claim. Absent = checklist writer only. */
  readonly noteLease?: (cell: BoardCell, seat: string, opts?: { readonly takeOverFrom?: string }) => { readonly ok: true } | { readonly ok: false; readonly holder: string };
  /** WORK-NEXT-LEASE-PRECHECK — the live nexus lease of a cell (holder seat ⊕ start), read BEFORE the checklist claim so a
   *  lease-held cell is skipped without touching the checklist. Absent/throws = none (the post-claim noteLease still guards). */
  readonly leaseOf?: (cell: BoardCell) => { readonly seat: string; readonly startedAt: string } | undefined;
  /** Latest update of an open PR naming the cell (progress signal `pr-update`); undefined = none known. */
  readonly prUpdatedMs?: (cell: BoardCell) => number | undefined;
  readonly prProtected?: (cell: BoardCell) => boolean;
  /** SEAT-AREA-GUARD (graphs/policies/seat-roles.yaml · kit/seat-area seatTakesCell): may this seat take this cell? A cell
   *  outside the caller's areas (MK · UX) — or any cell for a non-pool seat — is not offered. Absent/throws = every cell fits. */
  readonly seatFit?: (seat: string, cell: BoardCell) => { readonly ok: boolean; readonly area?: boolean };
  /** BLOCK-CHURN-AT-DOOR ① — the board cells the CALLER's own open PRs name (kit/work-pull/seat-wip ownPrCells · the PR
   *  writer by the #40846 land-refusal rule). An active one is its WIP: no new cell. Absent/throws = none. */
  readonly ownPrCells?: () => readonly { readonly pr: number; readonly cell: string }[];
  /** WORK-STIMULUS-PULL — 0-based board position in the board walk (0 = working board). Absent = 0. */
  readonly boardIndex?: number;
  /** WORK-STIMULUS-PULL — all walked board versions for atomic cross-board WIP-1 fencing inside SQLite. */
  readonly walkedVersions?: readonly string[];
  /** WORK-STIMULUS-PULL — completed cell count for `(seat, area)` (skill reinforcement lowers area threshold). */
  readonly stimulusCompletions?: (seat: string, area: string) => number;
  /** WORK-STIMULUS-PULL — optional per-area initial thresholds from the hand's seat contract (`seat-roles.yaml`). */
  readonly seatThresholds?: Readonly<Record<string, number>>;
  /** WORK-STIMULUS-PULL — seat-roles policy used to derive structured cell areas. */
  readonly seatRoles?: SeatRolesPolicy;
  /** FEATURE-OVERLAP-AT-CLAIM — claim-time overlap bundling / predecessor gate & hot-area WIP pull-score factor. Absent = disabled. */
  readonly overlapAtClaim?: (seat: string, cell: BoardCell) => ClaimOverlapDecision | undefined;
  /** WORKER-UNIFY-ONE-DOOR — the door's offer rule (src/worker/assign.ts offerable): the seat holding a live nexus lease on the
   *  cell when it is not the caller · undefined = offerable. A held cell is never tried (12-03: 148 «lease-held» lost claims
   *  piled on two cells — every hand ranked them first, swapped, then lost on the lease). Absent/throws = not checked here. */
  readonly leaseHeldBy?: (cell: BoardCell, seat: string) => string | undefined;
  /** WIP1-RELEASE-MERGED-LAND-REPAIR: true when PR `#N` is already MERGED; skips merged LAND-REPAIR-N cells and releases WIP-1 held on merged-PR cells. */
  readonly prMerged?: (pr: number) => boolean;
  /** LAND-REPAIR-CLOSED-PR-CLAIMABLE: true only when PR `#N` is positively known CLOSED without a merge (unknown → false). A
   *  `LAND-REPAIR-N` cell whose PR is closed and that no other open PR names (see `successorPrOf`) is obsolete: never offered,
   *  never a hand's WIP (12-19: 165 of 0.4.20's yellow LAND-REPAIR cells named closed PRs; hands claimed and sat on them). */
  readonly prClosed?: (pr: number) => boolean;
  /** LAND-REPAIR-CLOSED-PR-CLAIMABLE: an OPEN PR other than `#N` that names the cell id (a rebuild of the closed PR) — the cell
   *  carries on through it · undefined = none. Absent = none · a failed lookup keeps the cell live. */
  readonly successorPrOf?: (cell: BoardCell, pr: number) => number | undefined;
  /** LAND-REPAIR-CLOSED-PR-CLAIMABLE: settle an obsolete repair cell (its PR merged, or closed without a successor) as done ·
   *  best effort — a refused write leaves the cell skipped. */
  readonly closeObsoleteRepair?: (cell: BoardCell, pr: number, state: 'merged' | 'closed') => boolean | void;
  /** Optional open PR numbers set (keeps multi-PR cells active while another cited PR is still open). */
  readonly openPrNumbers?: () => ReadonlySet<number>;
  /** FLEET-SKIP-CLAIMED-CELLS (src/kit/cell-busy) — why someone else is already building this cell: another seat's live claim
   *  (claim ledger · until), an open PR naming it, or a fleet conductor goal in flight · undefined/null = free. Absent/throws = free. */
  readonly busyOf?: (cell: BoardCell, seat: string) => string | null | undefined;
  /** WORK-CLAIM-FREEZE-UNTIL-PR-CLEAN (work-pull.yaml new_claim_freeze ⊕ ledger) — on = no new cell: own WIP / own open PR continue
   *  (above), the only claims are repair-lane cells (LAND-REPAIR-*) and cells whose open PR has no live writer. Absent/throws = off. */
  readonly claimFreeze?: () => { readonly on: boolean; readonly repairLanes: readonly string[]; readonly adoptDraftPrs?: boolean; readonly line?: string } | undefined;
  /** WORK-CLAIM-FREEZE — an open PR naming the cell that nobody is writing (author hold expired · no live writer) · undefined = none. */
  readonly orphanPrOf?: (cell: BoardCell) => number | undefined;
}

export type WorkNextResult =
  | { readonly code: 0; readonly cell: BoardCell; readonly from: string | null; readonly line: string; readonly lentTo?: string; readonly waiting?: readonly string[]; readonly freeze?: string }
  | { readonly code: 3; readonly line: string; readonly breakdown?: string; readonly blocked?: 'host-disk' }
  | { readonly code: 4; readonly cell: BoardCell; readonly line: string };

const MIN = 60_000;
// HAND-NAME-GENERAL — a cell held under a seat's old name is that seat's (registry aliases via canonicalSeatId · lazy: msg-store
// loads after this module). An unparsable owner stays as written.
const ownerSeat = (owner: string | undefined): string => {
  const raw = (owner ?? '').split('/')[0]!.trim().toUpperCase();
  if (!raw) return raw;
  try { return (require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js')).canonicalSeatId(raw); } catch { return raw; }
};
const unowned = (owner: string | undefined): boolean => !owner || owner === '-' || owner.toLowerCase() === 'none';

/** Owner lease end: max(cell's last change, owner's last activity) + the lease (policy `writer.lease_min` · default
 *  {@link LEASE_MINUTES}; a lane-b cell: the lanes' holdMin). */
export function boardLeaseUntilMs(cell: Pick<BoardCell, 'updatedAt'> & { readonly id?: string }, ownerLastActiveMs: number | undefined, lanes?: CellLanes, leaseMin = LEASE_MINUTES): number {
  const stamps = [Date.parse(cell.updatedAt), ownerLastActiveMs ?? NaN].filter((t) => Number.isFinite(t));
  return (stamps.length ? Math.max(...stamps) : 0) + (cell.id ? handLeaseMinutes(cell.id, lanes, leaseMin) : leaseMin) * MIN;
}

/** WORK-PULL-REACHES-ROSTER — the live writer of a board cell (kit/work-pull liveWriter · the caller's activity clock ⊕ PRs). */
function liveWriterOf(cell: BoardCell, input: { nowMs: number; lastActiveMs: (seat: string) => number | undefined; prUpdatedMs?: (cell: BoardCell) => number | undefined; policy: PullPolicy }): string | undefined {
  const seat = cell.writer?.seat?.trim().toUpperCase();
  if (!seat) return undefined;
  let pr: number | undefined;
  try { pr = input.prUpdatedMs?.(cell); } catch { pr = undefined; }
  const activityMs = input.lastActiveMs(seat);
  return liveWriter(cell, { nowMs: input.nowMs, ...(activityMs !== undefined ? { activityMs } : {}), ...(pr !== undefined ? { prUpdatedMs: pr } : {}) }, input.policy);
}

function versionKey(v: string | undefined): number[] { return v ? v.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0) : [Number.MAX_SAFE_INTEGER]; }
function cmpVersion(a: string | undefined, b: string | undefined): number {
  const x = versionKey(a); const y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d; }
  return 0;
}

/** READY cells of `scope` for `seat`, best first. */
export function readyCells(cells: readonly BoardCell[], input: { seat: string; scope: string; nowMs: number; scopeOf: (seat: string) => string; lastActiveMs: (seat: string) => number | undefined; waitOf?: (cell: BoardCell) => CellWait | null | undefined; lanes?: CellLanes; externalStatusById?: ReadonlyMap<string, string> }): BoardCell[] {
  const status = new Map(cells.map((c) => [c.id, c.status]));
  return cells
    .filter((c) => c.status === 'yellow' && c.dispatchKind !== 'decision' && c.dispatchKind !== 'umbrella' && c.disposition !== 'block' && !waitingForOrder(c))
    .filter((c) => predecessorsSatisfied(c, status, input.externalStatusById))
    .filter((c) => !input.waitOf?.(c))
    .filter((c) => {
      if (unowned(c.owner)) return true;
      const owner = ownerSeat(c.owner);
      if (owner === input.seat) return false;
      // The scope's own coordinator holding a yellow cell = the board (leaders route, hands work).
      if (owner === input.scope) return true;
      return input.scopeOf(owner) === input.scope && boardLeaseUntilMs(c, input.lastActiveMs(owner), input.lanes) < input.nowMs;
    })
    .sort((a, b) => priorityRankOf(a.priority, legacy()) - priorityRankOf(b.priority, legacy()) || cmpVersion(a.deadlineVersion, b.deadlineVersion)
      || Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || a.id.localeCompare(b.id));
}

const LEGACY_LAZY: { p?: PullPolicy } = {};
/** The pre-policy board (P0 > P1 > P2) — read lazily (model.ts ⇄ kit/work-pull load order). */
const legacy = (): PullPolicy => (LEGACY_LAZY.p ??= legacyPullPolicy());

/** POOL-PULL-NEEDS-SPEC — an unowned cell with no measurable done-when (blank doneCriterion): not offered to hands. */
export const needsSpec = (c: Pick<BoardCell, 'owner' | 'doneCriterion'>): boolean => unowned(c.owner) && !c.doneCriterion?.trim();

export const cellLine = (c: BoardCell): string => `${c.id} · ${c.title.replace(/\s+/g, ' ').slice(0, 160)} · done-when: ${(c.doneCriterion?.trim() || c.title).replace(/\s+/g, ' ').slice(0, 240)}`;

export interface WorkNextOptions {
  readonly scope?: string;
  /** Unsolicited hand pulls leave coordinator-owned cells with their owner. */
  readonly handPull?: boolean;
  readonly targetCell?: string;
  /** DSP-OBSERVE-HOT-PATH — answer only «does the seat have its own active work» (code 4) and stop before the disk check and the
   *  pool walk (code 3 «no own WIP» otherwise). Exit 4 is decided entirely above the walk, so the code-4 answer is the full
   *  walk's. Peek-only (the board walk passes it on peek): DSP's dispatch door asks it for every idle hand and every
   *  assignment — the full peek re-ran the pool walk (git per LAND-REPAIR cell · lanes · overlap) at 37–137 s a seat. */
  readonly wipOnly?: boolean;
}

export function workNext(seatRaw: string, deps: WorkNextDeps, opts: WorkNextOptions = {}): WorkNextResult {
  // A tab still running under an old name pulls as its renamed seat (HAND-NAME-GENERAL · the same rule as cell owners).
  const seat = ownerSeat(seatRaw) || seatRaw.trim().toUpperCase();
  const scope = (opts.scope ?? deps.homeScope ?? deps.scopeOf(seat)).trim().toUpperCase();
  const nowMs = deps.now();
  const at = new Date(nowMs).toISOString();
  let restrictionReadError: string | undefined;
  let restrictionPolicyVersion: string | undefined;
  const checkRestriction = (hand: string, cell?: string): { version: string; ids: readonly string[] } | undefined => {
    if (!deps.restrictionOf) return undefined;
    try {
      const res = deps.restrictionOf(hand, cell);
      restrictionPolicyVersion ??= res.version;
      if (res.error) restrictionReadError ??= res.error;
      return res;
    } catch (error) {
      restrictionPolicyVersion = 'read-error';
      restrictionReadError ??= error instanceof Error ? error.message : String(error);
      return { version: 'read-error', ids: [] };
    }
  };
  const record = (row: Record<string, unknown>): void => {
    try {
      deps.record?.({
        at, seat, scope, version: deps.version,
        ...(deps.versionReason ? { versionReason: deps.versionReason } : {}),
        ...(restrictionPolicyVersion ? { policyVersion: restrictionPolicyVersion } : {}),
        ...(restrictionReadError ? { restrictionReadError } : {}),
        ...row,
      });
    } catch { /* the ledger never blocks a claim */ }
  };
  if (opts.handPull && (isSeatCoordinator(seat, deps.seatRoles) || deps.isCoordinator?.(seat))) {
    record({ outcome: 'coordinator-seat' });
    return { code: 3, line: `${seat} · coordinators cannot pull hand cells` };
  }
  const seatRestriction = checkRestriction(seat);
  if (seatRestriction?.ids.length) {
    record({ outcome: 'policy-restricted', restrictions: seatRestriction.ids, policyVersion: seatRestriction.version });
    return { code: 3, line: `${seat} · policy restriction ${seatRestriction.ids.join(', ')} (snapshot ${seatRestriction.version})` };
  }
  let policy: PullPolicy;
  try { policy = deps.policy?.() ?? legacy(); } catch { policy = legacy(); }
  // Filter before both owned WIP and pool selection. Keep the ledger intact for inspection.
  const markers = policy.fixtureMarkers ?? livePullPolicy().policy.fixtureMarkers;
  const fixtureIds: string[] = [];
  const cells = deps.cells().filter(cell => {
    if (cell.status !== 'yellow' || !markers) return true;
    const done = cell.doneCriterion?.trim() ?? '';
    const bareFixture = /^[\w.-]+$/.test(done) && markers.bareFileSuffixes.some(suffix => done.endsWith(suffix));
    const by = markers.ids.includes(cell.id) ? 'id'
      : markers.done.includes(done) || bareFixture ? 'doneCriterion' : undefined;
    if (!by) return true;
    fixtureIds.push(cell.id);
    record({ outcome: 'fixture-skip', cell: cell.id, by });
    return false;
  });
  // WORK-PULL-REACHES-ROSTER — a coordinator-held cell is the caller's when the caller is its live writer; a cell with
  // another live writer is that hand's (not the coordinator's, not the board's).
  const writerOf = (c: BoardCell): string | undefined => liveWriterOf(c, { nowMs, lastActiveMs: deps.lastActiveMs, ...(deps.prUpdatedMs ? { prUpdatedMs: deps.prUpdatedMs } : {}), policy });
  const holderOf = (c: BoardCell): string => writerOf(c) ?? ownerSeat(c.owner);
  // WIP 1 counts ACTIVE work: the caller's own yellow cells that wait on someone else do not block a claim.
  // ASSIGN-ONE-DOOR (HAND-23) — an umbrella / decision cell is never WIP (kit/stage-ledger never_dispatch_kinds).
  // WIP-GUARD-AUTOPARK — the caller's OWN writer row counts even after its 45-min writer lease ran out: the lease frees the
  // cell for other hands, never hides it from its writer (12-01: HAND-AGY-2's lease-expired LOOP-TAB-PARITY was not «mine»,
  // so it was neither continued nor excluded — and the atomic fence, which reads the raw writer, refused every claim).
  const isCoordinator = deps.isCoordinator ?? ((s: string) => s === scope);
  const sharedCapacity = sharedSeatWipCapacity(seat);
  const wipCapacity = sharedCapacity ?? 1;
  const wipLabel = `WIP ${wipCapacity}`;
  const handPull = opts.handPull === true;
  const blockOf = (cell: BoardCell) => {
    if (cell.disposition === 'block') return 'blocked' as const;
    const status = (() => { try { return deps.blockOf?.(cell); } catch { return undefined; } })();
    if (!cell.owner && (!status || status === 'ready') && /^answered-order:msg#\d+$/m.test(cell.evidence ?? '')) return 'reoffer' as const;
    return status;
  };
  const parkedOf = (cell: BoardCell): 'parked' | null => {
    const block = blockOf(cell);
    return block === 'blocked' || (handPull && block === 'reserved') ? 'parked' : null;
  };
  const statusById = new Map(cells.map((c) => [c.id, c.status]));
  const predecessorsMet = (c: BoardCell): boolean =>
    (c.predecessors ?? []).every((p) => { const s = statusById.get(p); return s === 'green' || s === 'done'; });
  const ownWriter = (c: BoardCell): boolean => !!c.writer?.seat && ownerSeat(c.writer.seat) === seat;
  let openPrCache: ReadonlySet<number> | undefined;
  const openPrs = (): ReadonlySet<number> | undefined => {
    if (openPrCache !== undefined) return openPrCache;
    try { openPrCache = deps.openPrNumbers?.(); } catch { openPrCache = undefined; }
    return openPrCache;
  };
  const isPrMerged = (pr: number): boolean => { try { return deps.prMerged?.(pr) === true; } catch { return false; } };
  const isMergedPrCell = (c: BoardCell): boolean => !!deps.prMerged && cellMergedPrNumber(c, isPrMerged, openPrs()) !== null;
  const isPrClosed = (pr: number): boolean => { try { return deps.prClosed?.(pr) === true; } catch { return false; } };
  // LAND-REPAIR-CLOSED-PR-CLAIMABLE — a LAND-REPAIR-N cell is off the pool when #N merged (whatever else is open · the pre-existing
  // merged skip) or closed with no open PR naming the cell (a rebuild PR keeps it live).
  type Obsolete = { pr: number; state: 'merged' | 'closed' };
  const obsoleteRepairMemo = new Map<string, Obsolete | null>();
  const obsoleteRepairOf = (c: BoardCell): Obsolete | null => {
    if (obsoleteRepairMemo.has(c.id)) return obsoleteRepairMemo.get(c.id)!;
    let out: Obsolete | null = null;
    const pr = parseRepairPrNumber(c.id);
    if (pr !== null && (deps.prMerged || deps.prClosed)) {
      const state = isPrMerged(pr) ? 'merged' : isPrClosed(pr) ? 'closed' : null;
      if (state === 'merged') out = { pr, state };
      if (state === 'closed') {
        try {
          if (deps.successorPrOf?.(c, pr) === undefined) out = { pr, state };
        } catch { /* Unknown successor: keep the repair live. */ }
      }
    }
    obsoleteRepairMemo.set(c.id, out);
    return out;
  };
  const isMergedRepair = (c: BoardCell): boolean => obsoleteRepairOf(c) !== null;
  // Settle (done + evidence) — true only when the write happened. A board cell nobody writes is settled by whichever pull meets
  // it; a hand-held one only by its hand (obsoleteMine) so a live writer is never overwritten from outside.
  const settledObsolete = new Map<string, boolean>();
  const settleObsolete = (c: BoardCell): boolean => {
    const o = obsoleteRepairOf(c);
    if (!o) return false;
    if (settledObsolete.has(c.id)) return settledObsolete.get(c.id)!;
    let ok = false;
    try { ok = deps.closeObsoleteRepair ? deps.closeObsoleteRepair(c, o.pr, o.state) !== false : false; } catch { ok = false; }
    settledObsolete.set(c.id, ok);
    return ok;
  };
  // SEAT-WORK-PULL-SKIP-COORDINATOR:
  // 1) A coordinator-owned yellow cell with no self-writer (`owner === seat && !ownWriter(c)`) is the coordinator's board
  //    queue for hands — never the coordinator's own active WIP-1 (a coordinator claiming a cell for itself sets writer=self).
  // 2) A cell with unfinished/missing predecessors cannot be continued yet, so it must not return code=4 wip-continue.
  const isBoardOnlyCoordCell = (c: BoardCell): boolean =>
    isCoordinator(seat) && !ownWriter(c) && !unowned(c.owner) && ownerSeat(c.owner) === seat;
  const mineAll = cells.filter((c) => c.status === 'yellow' && !isNeverWork(c) && (!unowned(c.owner) || c.writer) && (holderOf(c) === seat || ownWriter(c)) && !isBoardOnlyCoordCell(c));
  const unmetPredMine = mineAll.filter((c) => !predecessorsMet(c));
  const mine = mineAll.filter(predecessorsMet)
    .sort((a, b) => priorityRankOf(a.priority, policy) - priorityRankOf(b.priority, policy) || Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || a.id.localeCompare(b.id));
  // IDLE-WITH-WORK-CLAIM-FOR — a WAIT PARK (cell-blocks.jsonl park row · the hand keeps the cell) is a wait until its party answers.
  const autoParks = new Map<string, AutoPark>();
  const autoParkOf = (c: BoardCell): CellWait | null => {
    let p: AutoPark | null | undefined;
    try { p = deps.parkOf?.(c); } catch { p = null; }
    if (!p) return null;
    autoParks.set(c.id, p);
    return p.wait;
  };
  const waits = new Map(mine.map((c) => { const park = autoParkOf(c); return [c.id, deps.waitOf?.(c) ?? parkedOf(c) ?? park] as const; }));
  const mergedPrSet = new Set(mineAll.filter(isMergedPrCell).map((c) => c.id));
  // LAND-REPAIR-CLOSED-PR-CLAIMABLE — the hand lets go of an obsolete repair cell (closed / merged PR, no successor) and the
  // cell is settled done, so the next pull walks on instead of «continue your own cell» on a PR nobody can land.
  // A merged one is released as before; a closed one only once it is settled (the settle re-reads CLOSED live) — a failed or
  // skipped settle keeps the hand on it (r3: never a released WIP whose cell stays yellow on a PR that may be reopened).
  const obsoleteMine = mineAll.map((c) => ({ c, o: obsoleteRepairOf(c) }))
    .filter((x): x is { c: BoardCell; o: Obsolete } => x.o !== null)
    .filter(({ c, o }) => { const settled = settleObsolete(c); return o.state === 'merged' || settled; });
  // Spend the bounded live reads on held WIP first. Still settle unwritten repairs before any
  // continuation return, including cells blocked by a wait or predecessor.
  for (const c of cells) {
    if (c.status !== 'yellow' || parseRepairPrNumber(c.id) === null || writerOf(c) || c.writer?.seat) continue;
    if (!unowned(c.owner) && !isCoordinator(ownerSeat(c.owner))) continue;
    settleObsolete(c);
  }
  for (const { c } of obsoleteMine) mergedPrSet.add(c.id);
  if (obsoleteMine.length) record({ outcome: 'obsolete-repair-release', cells: obsoleteMine.map(({ c, o }) => `${c.id}:#${o.pr}:${o.state}`) });
  // One park row per own parked cell (the ledger reader dedupes by cell ⊕ pr ⊕ head · peek writes none).
  for (const [cell, p] of autoParks) record({ outcome: 'auto-park', cell, pr: p.pr, head12: p.head12, wait: p.wait, owner: p.owner, ...(p.readyAtMs ? { readyAt: new Date(p.readyAtMs).toISOString() } : {}) });
  if (mergedPrSet.size) record({ outcome: 'merged-pr-release', cells: [...mergedPrSet] });
  const active = mine.filter((c) => !waits.get(c.id) && !mergedPrSet.has(c.id));
  // Share the triage snapshot between WIP and pool decisions. Keep empty WIP probes cheap.
  const isJudge = deps.isJudge ?? ((s: string) => isJudgeRole(s, { parentOf: deps.scopeOf }));
  let snapshot: CellLanes | null | undefined;
  const readLanes = () => {
    if (snapshot === undefined) {
      try { snapshot = deps.lanes?.() ?? null; } catch { snapshot = null; }
    }
    return snapshot ?? undefined;
  };
  const makerHandoff = (cell: BoardCell) => {
    const lane = readLanes()?.cells[cell.id];
    if ((lane !== 'judge' && lane !== 'evidence') || isJudge(seat)) return undefined;
    return lane === 'evidence'
      ? `${cell.id} · attach evidence only and request a verdict from the judge butler`
      : `${cell.id} · awaiting judge review`;
  };
  const held = active[0];
  if (held && active.length >= wipCapacity) {
    const restriction = checkRestriction(seat, held.id);
    if (restriction?.ids.length) {
      record({ outcome: 'policy-restricted', cell: held.id, restrictions: restriction.ids, policyVersion: restriction.version });
      return { code: 3, line: `${held.id} · policy restriction ${restriction.ids.join(', ')} (snapshot ${restriction.version})` };
    }
    const handoff = makerHandoff(held);
    record({ outcome: 'wip', cell: held.id, ...(handoff ? { lane: readLanes()?.cells[held.id] } : {}), ...(mine.length > 1 ? { waiting: mine.filter((c) => waits.get(c.id)).map((c) => `${c.id}:${waits.get(c.id)}`) } : {}) });
    return { code: 4, cell: held, line: handoff ?? `${wipLabel} — continue your own cell ${cellLine(held)}` };
  }
  // PR-DONE: a waiting cell whose PR is not yet handed off (dirty tree · unpushed commits) is closed first.
  for (const c of mine) {
    if (sharedCapacity !== undefined && !waits.get(c.id)) continue;
    if ((handPull && parkedOf(c)) || mergedPrSet.has(c.id)) continue;
    let todo: string | null = null;
    try { todo = deps.prDone?.(c) ?? null; } catch { todo = null; }
    if (todo) {
      const restriction = checkRestriction(seat, c.id);
      if (restriction?.ids.length) {
        record({ outcome: 'policy-restricted', cell: c.id, restrictions: restriction.ids, policyVersion: restriction.version });
        return { code: 3, line: `${c.id} · policy restriction ${restriction.ids.join(', ')} (snapshot ${restriction.version})` };
      }
      record({ outcome: 'pr-done', cell: c.id, todo });
      return { code: 4, cell: c, line: `PR-DONE — finish your own cell ${cellLine(c)} first: ${todo}; then eln work next` };
    }
  }
  const waiting = mine.filter(c => waits.get(c.id)).map((c) => `${c.id}:${waits.get(c.id)}`);
  // BLOCK-CHURN-AT-DOOR ① — the caller's own open PR is its WIP even with no cell held (11-29: the door handed PR authors new
  // cells and they blocked them at once). Active = yellow · not waiting on someone else (verdict · receipt · land · HOLD) ·
  // not parked on another seat's answer · not another hand's (live writer / hand owner).
  let ownPrs: readonly { readonly pr: number; readonly cell: string }[] = [];
  try { ownPrs = deps.ownPrCells?.() ?? []; } catch { ownPrs = []; }
  const byId = new Map(cells.map((c) => [c.id, c]));
  const activePrs = ownPrs.map((o) => ({ o, c: byId.get(o.cell) })).filter(({ o, c }) => {
    if (!c || c.status !== 'yellow' || waitingForOrder(c) || isMergedPrCell(c) || isPrMerged(o.pr) || !predecessorsMet(c) || deps.waitOf?.(c)) return false;
    if (parkedOf(c)) return false;
    const h = writerOf(c) ?? (unowned(c.owner) ? undefined : ownerSeat(c.owner));
    return !h || h === seat || isCoordinator(h);
  });
  const prWip = activePrs[0];
  const occupied = new Set([...active.map(c => c.id), ...activePrs.map(({ o }) => o.cell)]);
  if (prWip?.c && occupied.size >= wipCapacity) {
    record({ outcome: 'wip-pr', cell: prWip.c.id, pr: prWip.o.pr });
    return { code: 4, cell: prWip.c, line: `${wipLabel} — your open PR #${prWip.o.pr} is your work: continue ${cellLine(prWip.c)} (push · pregate --light · gh pr ready) — no new cell ${sharedCapacity === undefined ? 'while it is open' : 'until a slot frees'}` };
  }
  // DSP-OBSERVE-HOT-PATH: every peek exit 4 is above (the walk's other exit 4 — a lost race on the atomic WIP fence, «concurrent
  // claim» / shared-seat «capacity reached» — cannot happen in a peek: peekDeps swaps always succeed) — a WIP-only probe stops
  // here (no disk read · no pool walk). A shared seat below its WIP capacity answers 3 here as the full peek answers 0/3.
  if (opts.wipOnly) return { code: 3, line: `${seat} · no own active cell (wip-only probe · ${deps.version})` };
  // CELL-OWNERSHIP-SPLIT E3 — a supervisor seat (policy ownership.supervisor_seats) holds accountability, never an execution
  // lease: a pool pull and a named claim (`eln work claim` / --cell · r1 ②) both answer «일감 0» here (its own WIP above still
  // continues). Rollback = ownership.split: false.
  if (isSupervisorSeat(seat, policy.ownership)) {
    record({ outcome: 'supervisor-no-lease', ...(opts.targetCell ? { cell: opts.targetCell } : {}) });
    return { code: 3, line: `${seat} · supervisor seat — accountable, not an executor: no execution lease (work-pull.yaml ownership.supervisor_seats)` };
  }
  // Apply disk pressure only to new claims. Existing work, including PR handoff, can still continue.
  if (!isCoordinator(seat)) {
    let disk: WorkNextDiskSnapshot | undefined;
    try { disk = deps.hostDisk?.(); } catch (error) {
      record({ outcome: 'host-disk-unmeasured', error: String(error) });
    }
    if (disk && (disk.held || (disk.freeMb !== null && disk.freeMb < disk.minimumFreeMb))) {
      const reason = disk.held
        ? 'the guardian is holding work for disk recovery'
        : `${disk.freeMb} MiB free, below the ${disk.minimumFreeMb} MiB floor`;
      record({ outcome: 'host-disk-blocked', ...disk });
      return { code: 3, blocked: 'host-disk', line: `No new work for ${seat} on ${disk.host}: ${reason}.` };
    }
  }
  let rank: ReadonlyMap<string, number> | undefined;
  try { rank = deps.rosterRank?.(); } catch { rank = undefined; }
  // HAND-PULL-ON-BLOCK — a cell blocked on a seat that has not answered is never READY; once it answers, its last holder
  // gets it first (ranked first) and other hands wait out the grace window (cell-block.ts blockState).
  const pullHint = (cell: BoardCell) => {
    try { return deps.hintOf?.(cell); } catch { return undefined; }
  };
  const hintedSeat = (hint: ReturnType<typeof pullHint>) => (typeof hint === 'string' ? hint : hint?.seat)?.trim().toUpperCase() || undefined;
  const hintOf = (cell: BoardCell) => hintedSeat(pullHint(cell));
  // WORK-NEXT-HINTED-COORD-CELL-PULL — a hint written under a seat's old name / any case is that seat's (HAND-NAME-GENERAL).
  const hintedToMe = (cell: BoardCell): boolean => { const h = hintOf(cell); return !!h && (ownerSeat(h) || h) === seat; };
  let requireDoneWhen = false;
  try { requireDoneWhen = deps.requireDoneWhen?.() === true; } catch { requireDoneWhen = true; }
  const skippedSpec: string[] = [];
  const skippedArea: string[] = [];
  // FEATURE-OVERLAP-AT-CLAIM ①② — cells gated behind an overlapping in-progress peer owned by another seat, and per-cell overlap decisions.
  const skippedOverlap: string[] = [];
  const overlapByCell = new Map<string, ClaimOverlapDecision>();
  // WORK-BLOCK-CLOCK ③ — a cell an open block keeps off the pool is named on the row too («blocked-on <X> since <at>»):
  // 11-29 ~240 blocked cells never showed in work-next.jsonl, so «일감 0» read as needs-spec only.
  const skippedBlocked: string[] = [];
  const skippedCoordinator: string[] = [];
  // CELL-OWNERSHIP-SPLIT — C3 incident / mail lanes off the hand pool · C2 coordinator cells needing a capability the hand lacks.
  const skippedLane: string[] = [];
  const skippedRequires: string[] = [];
  const ownership = policy.ownership;
  const split = ownership?.split === true;
  const handSkills = (() => { try { return deps.skillsOf?.(seat) ?? []; } catch { return []; } })();
  // r1 ② · r1b must — the lane / requires guards hold for every non-coordinator caller, whatever the door: the pool pull
  // (handPull), a named claim (`eln work claim` → targetCell), DSP's claim-for (claim-for-live.ts · no options) and the HQ
  // query read model. A coordinator caller keeps its own lanes. split: false = offPoolLane undefined ⊕ no requires = the old pull.
  const handCaller = !isCoordinator(seat);
  const blockedLine = (cell: BoardCell, b: 'blocked' | 'reserved'): string => {
    let info: { on: string; by: string; at: string } | undefined;
    try { info = deps.blockInfo?.(cell); } catch { info = undefined; }
    if (!info) return `${cell.id} ${b}`;
    return b === 'blocked' ? `${cell.id} blocked-on ${info.on} since ${info.at}` : `${cell.id} reoffer-grace ${info.by} (answered by ${info.on})`;
  };
  // ASSIGN-SINGLE-WRITER-AT-DOOR — cells another seat writes (live writer · open PR from another seat), recorded on the row.
  const skippedWriter: string[] = [];
  // WORK-NEXT-ALL-ACTIVE-VERSIONS ② — coordinator-held cells still inside the coordinator's own hold (coordinator_hold_min).
  const skippedHold: string[] = [];
  const skippedMergedRepair: string[] = [];
  // FLEET-SKIP-CLAIMED-CELLS — cells someone else is already building (a live claim · an open PR · a conductor goal).
  const skippedBusy: string[] = [];
  const lanes = readLanes();
  const target = opts.targetCell && byId.get(opts.targetCell);
  if (target && target.status === 'yellow') {
    const handoff = makerHandoff(target);
    if (handoff) {
      record({ outcome: 'landed-handoff', cell: target.id, lane: lanes?.cells[target.id] });
      return { code: 3, line: handoff, breakdown: handoff };
    }
  }
  let externalStatusById: ReadonlyMap<string, string> | undefined;
  try { externalStatusById = deps.crossVersionStatus?.(); } catch { externalStatusById = undefined; }
  // ROSTER-SUPPLY-FOLLOW-RANK — a ranked cell's open predecessors take its place (right before it): the roster leads through its
  // predecessor chain instead of skipping a ranked-but-blocked cell for rank 17+ (12-19: demo cells 6~14 · 0 claims in 1.5 h).
  let rosterLiftedFor: ReadonlyMap<string, string> = new Map();
  if (rank?.size && deps.rosterLift !== false) { const lifted = liftRosterRank(rank, cells, externalStatusById); rank = lifted.rank; rosterLiftedFor = lifted.liftedFor; }
  const areaMatchByCell = new Map<string, boolean>();
  // WORK-CLAIM-FREEZE-UNTIL-PR-CLEAN (CEO 12-19 17:1x «오늘은 기존 PR 처리만») — frozen: the pool walk sees only PR repair work
  // (repair-lane cells · cells whose open PR nobody writes) and every pool guard below still applies (readiness · waits · writers ·
  // skills · judge/maker side · lanes · requires · seat areas · busy · leases · restrictions). Stimulus / roster order is skipped.
  let freeze: ReturnType<NonNullable<WorkNextDeps['claimFreeze']>>;
  try { freeze = deps.claimFreeze?.(); } catch { freeze = undefined; }
  const frozen = freeze?.on === true;
  const freezeKind = new Map<string, { kind: 'land-repair' | 'pr-adopt'; pr?: number }>();
  const freezeCell = (c: BoardCell): boolean => {
    if (isRepairLaneCell(c.id, { repairLanes: freeze!.repairLanes })) { freezeKind.set(c.id, { kind: 'land-repair' }); return true; }
    let pr: number | undefined;
    try { pr = deps.orphanPrOf?.(c); } catch { pr = undefined; }
    if (pr === undefined) return false;
    freezeKind.set(c.id, { kind: 'pr-adopt', pr });
    return true;
  };
  const candidates = poolCandidates(cells, { ...(frozen ? { only: freezeCell } : {}), ...(lanes ? { lanes } : {}), ...(externalStatusById ? { externalStatusById } : {}), policy, allowOwnCoordinatorQueue: sharedCapacity !== undefined && isCoordinator(seat), ...(rank ? { rosterRank: rank } : {}), liveWriter: writerOf, prProtected: deps.prProtected, onHeld: (cell) => { if (writerOf(cell) !== seat) skippedWriter.push(cell.id); }, onCoordinatorHold: (cell) => { skippedHold.push(cell.id); }, isMergedRepair, onMergedRepair: (cell) => { skippedMergedRepair.push(cell.id); }, hintedToMe, seat, scope, nowMs, scopeOf: deps.scopeOf, isCoordinator, lastActiveMs: deps.lastActiveMs,
    isJudge, priorityOrder: safeOrder(deps), skills: deps.skillsOf?.(seat) ?? [], ...(deps.waitOf ? { waitOf: deps.waitOf } : {}) })
    // Landed yellow is not fresh maker work; preserve judge pulls and existing WIP handling.
    .filter(({ cell }) => !makerHandoff(cell))
    .filter(({ cell }) => opts.targetCell === undefined || cell.id === opts.targetCell)
    .filter(({ cell }) => { const b = blockOf(cell); if (b !== 'blocked' && b !== 'reserved') return true; skippedBlocked.push(blockedLine(cell, b)); return false; })
    .filter(({ cell }) => {
      if (!handCaller) return true;
      const lane = frozen && freezeKind.get(cell.id)?.kind === 'land-repair' ? undefined : offPoolLane(cell.id, ownership);
      if (lane) { skippedLane.push(`${cell.id}: ${lane}`); return false; }
      // C2 adapter (r1 ③) — a marked cell (crown · 실기 · 보안4 → requires) needs the capability whoever owns it.
      if (!split) return true;
      const missing = missingRequires(cell, handSkills, ownership);
      if (!missing.length) return true;
      skippedRequires.push(`${cell.id}: requires ${missing.join('+')}`);
      return false;
    })
    .filter(({ cell }) => {
      if (!handPull || unowned(cell.owner) || !isCoordinator(ownerSeat(cell.owner))) return true;
      // CELL-OWNERSHIP-SPLIT C1 — the owner is accountable, not the executor: a ready code cell a coordinator is accountable
      // for is a hand's to write (writer · the coordinator stays owner · the same lease path as a hint). Marked cells the hand
      // lacks the capability for were already left out above (requires).
      if (split) return true;
      // WORK-NEXT-HINTED-COORD-CELL-PULL — a coordinator cell DSP / the OP planner hinted to THIS hand is the hand's to write
      // (OP-PULL-HINT · work-pull.yaml «the coordinator's cell is the board, the hand is the writer»): it passes as writer and
      // the coordinator stays owner. The hint is fresh only (the CLI drops expired ones); a cell inside the coordinator's own
      // hold (coordinator_hold_min) never reached here (poolCandidates · coordinator-hold). Unhinted or another hand's hint =
      // skipped as before (#43484).
      if (hintedToMe(cell)) return true;
      skippedCoordinator.push(cell.id);
      return false;
    })
    .filter(({ cell }) => {
      let why: string | null | undefined;
      try { why = deps.busyOf?.(cell, seat); } catch { why = undefined; }
      // frozen adoption: the ownerless open PR itself is what makes the cell «busy» — any other reason (a live claim · lease) holds
      if (why && frozen && freezeKind.get(cell.id)?.kind === 'pr-adopt' && /^open PR /u.test(why)) return true;
      if (!why) return true;
      skippedBusy.push(`${cell.id}: ${why}`);
      return false;
    })
    .filter(({ cell }) => !checkRestriction(seat, cell.id)?.ids.length)
    .filter(({ cell }) => { if (!requireDoneWhen || !needsSpec(cell)) return true; skippedSpec.push(cell.id); return false; })
    .filter(({ cell }) => {
      let ok = true;
      let area = false;
      try {
        const fit = deps.seatFit?.(seat, cell);
        if (fit) { ok = fit.ok !== false; area = fit.area === true; }
      } catch { ok = true; }
      if (!ok) skippedArea.push(cell.id);
      else if (area) areaMatchByCell.set(cell.id, true);
      return ok;
    })
    .filter(({ cell }) => {
      if (!deps.overlapAtClaim) return true;
      let ov: ClaimOverlapDecision | undefined;
      try { ov = deps.overlapAtClaim(seat, cell); } catch { ov = undefined; }
      if (!ov) return true;
      overlapByCell.set(cell.id, ov);
      if (ov.decision === 'predecessor') {
        skippedOverlap.push(ov.line);
        return false;
      }
      return true;
    });
  const hintRank = (cell: BoardCell) => (hintedToMe(cell) ? 0 : hintOf(cell) ? 2 : 1);
  const overlapOrderRank = (cell: BoardCell): number => {
    const ov = overlapByCell.get(cell.id);
    if (!ov) return 1;
    if (ov.decision === 'bundle') return 0;
    if (ov.pullScoreFactor < 1) return 2;
    return 1;
  };
  const reoffered = candidates.filter(({ cell }) => blockOf(cell) === 'reoffer');
  // Reserve (native `reserve` ⊕ legacy «[예비 …]») only when no roster cell is claimable (the caller's own re-offered cell comes back whatever it is).
  const others = candidates.filter(({ cell }) => blockOf(cell) !== 'reoffer');
  const roster = others.filter(({ cell }) => rosterClass(cell, policy, rank));
  const rawRest = roster.length ? roster : others;
  const reserveHeld = roster.length ? others.length - roster.length : 0;
  // WORK-STIMULUS-PULL — Bonabeau·Theraulaz response threshold filter & ranking (when policy.stimulus.enabled).
  const skippedThreshold: string[] = [];
  const stimulusEvalByCell = new Map<string, StimulusEvaluation>();
  let rest = rawRest;
  const stimPolicy = policy.stimulus?.enabled ? policy.stimulus : null;
  if (stimPolicy) {
    const stimulated: PoolCandidate[] = [];
    for (const cand of rawRest) {
      const area = cellAreaOf(cand.cell, { isCoordinator, ...(deps.seatRoles ? { seatRoles: deps.seatRoles } : {}) });
      let completions = 0;
      try { completions = deps.stimulusCompletions?.(seat, area) ?? 0; } catch { completions = 0; }
      const rawEv = evaluateStimulus(cand.cell, {
        seat,
        nowMs,
        boardIndex: deps.boardIndex ?? 0,
        ...(rank?.has(cand.cell.id) ? { rosterRank: rank.get(cand.cell.id)! } : {}),
        unclaimed: true,
        area,
        areaMatch: areaMatchByCell.get(cand.cell.id) === true,
        completions,
        ...(deps.seatThresholds ? { contractThresholds: deps.seatThresholds } : {}),
        isCoordinator,
        ...(deps.seatRoles ? { seatRoles: deps.seatRoles } : {}),
      }, stimPolicy);
      // FEATURE-OVERLAP-AT-CLAIM ② — hot-area WIP limit lowers pull score ("finish before starting").
      const factor = overlapByCell.get(cand.cell.id)?.pullScoreFactor ?? 1;
      const ev: StimulusEvaluation = factor < 1
        ? (() => {
            const scaled = rawEv.score.stimulus * factor;
            return {
              ...rawEv,
              score: { ...rawEv.score, stimulus: scaled },
              stimulated: scaled > rawEv.threshold.effective,
              responseRatio: scaled / rawEv.threshold.effective,
            };
          })()
        : rawEv;
      stimulusEvalByCell.set(cand.cell.id, ev);
      if (ev.stimulated) stimulated.push(cand);
      else skippedThreshold.push(`${cand.cell.id} (${ev.score.stimulus.toFixed(2)}≤${ev.threshold.effective.toFixed(2)})`);
    }
    const rOf = (c: BoardCell): number => rank?.get(c.id) ?? Number.POSITIVE_INFINITY;
    rest = stimulated.sort((a, b) => {
      const ba = overlapByCell.get(a.cell.id)?.decision === 'bundle' ? 0 : 1;
      const bb = overlapByCell.get(b.cell.id)?.decision === 'bundle' ? 0 : 1;
      if (ba !== bb) return ba - bb;
      const ra = rOf(a.cell); const rb = rOf(b.cell);
      if (ra !== rb) return ra < rb ? -1 : 1;
      const ea = stimulusEvalByCell.get(a.cell.id)!;
      const eb = stimulusEvalByCell.get(b.cell.id)!;
      if (Math.abs(eb.responseRatio - ea.responseRatio) > 1e-9) return eb.responseRatio - ea.responseRatio;
      return cmpVersion(a.cell.deadlineVersion, b.cell.deadlineVersion)
        || Date.parse(a.cell.updatedAt) - Date.parse(b.cell.updatedAt)
        || a.cell.id.localeCompare(b.cell.id);
    });
  } else if (overlapByCell.size > 0) {
    // Non-stimulus path: bundled same-hand cells first, then normal cells, then over-WIP hot-area cells.
    rest = [...rawRest].sort((a, b) => overlapOrderRank(a.cell) - overlapOrderRank(b.cell));
  }
  const skipped = skippedSpec.length || skippedArea.length || skippedWriter.length || skippedBlocked.length || skippedCoordinator.length || skippedThreshold.length || skippedHold.length || skippedOverlap.length || skippedMergedRepair.length || skippedBusy.length || skippedLane.length || skippedRequires.length
    ? {
      skipped: {
        ...(skippedSpec.length ? { 'needs-spec': skippedSpec.slice(0, 20) } : {}),
        ...(skippedArea.length ? { 'off-area': skippedArea.slice(0, 20) } : {}),
        ...(skippedWriter.length ? { 'single-writer': skippedWriter.slice(0, 20) } : {}),
        ...(skippedHold.length ? { 'coordinator-hold': skippedHold.slice(0, 20) } : {}),
        ...(skippedMergedRepair.length ? { 'merged-repair': skippedMergedRepair.slice(0, 20) } : {}),
        ...(skippedBusy.length ? { busy: skippedBusy.slice(0, 20), busyCount: skippedBusy.length } : {}),
        ...(skippedBlocked.length ? { blocked: skippedBlocked.slice(0, 20), blockedCount: skippedBlocked.length } : {}),
        ...(skippedCoordinator.length ? { 'coordinator-owned': skippedCoordinator.slice(0, 20) } : {}),
        ...(skippedLane.length ? { 'off-pool-lane': skippedLane.slice(0, 20), offPoolLaneCount: skippedLane.length } : {}),
        ...(skippedRequires.length ? { requires: skippedRequires.slice(0, 20) } : {}),
        ...(skippedThreshold.length ? { 'below-threshold': skippedThreshold.slice(0, 20), belowThresholdCount: skippedThreshold.length } : {}),
        ...(skippedOverlap.length ? { 'overlap-predecessor': skippedOverlap.slice(0, 20), overlapPredecessorCount: skippedOverlap.length } : {}),
      },
    }
    : {};
  // stable: within each hint rank the pool / stimulus order stands
  // WIP-GUARD-AUTOPARK — the caller's own waiting / parked cells are never «next work» (a lease-expired own writer row made the
  // pool offer the hand its own parked cell back · sim SUP-WIP-AUTOPARK P1).
  const mineIds = new Set(mineAll.map((c) => c.id));
  if (sharedCapacity !== undefined) for (const { o } of activePrs) mineIds.add(o.cell);
  // WORKER-UNIFY-ONE-DOOR — a cell another seat holds a live lease on is not offered (skipped, never a lost claim).
  const skippedLease: string[] = [];
  const leaseHeld = (cell: BoardCell): boolean => {
    let holder: string | undefined;
    try { holder = deps.leaseHeldBy?.(cell, seat); } catch { holder = undefined; }
    if (holder === undefined) return false;
    skippedLease.push(cell.id);
    return true;
  };
  // DSP persists the assignment before posting mail. Honor it ahead of the pool's reserve and stimulus
  // preferences, even when the hand has not opened the mail. The same eligibility and claim fences apply.
  const assigned = candidates.filter(({ cell }) => {
    const hint = pullHint(cell);
    return typeof hint === 'object' && hint.by?.trim().toUpperCase() === 'DSP' && hintedToMe(cell);
  });
  const freezeOrdered = frozen ? [...candidates].sort((a, b) => (freezeKind.get(a.cell.id)?.kind === 'land-repair' ? 0 : 1) - (freezeKind.get(b.cell.id)?.kind === 'land-repair' ? 0 : 1)
    || priorityRankOf(a.cell.priority, policy) - priorityRankOf(b.cell.priority, policy) || Date.parse(a.cell.updatedAt) - Date.parse(b.cell.updatedAt) || a.cell.id.localeCompare(b.cell.id)) : [];
  const ordered = (frozen ? freezeOrdered : [...new Set([...assigned, ...reoffered, ...[0, 1, 2].flatMap((r) => rest.filter(({ cell }) => hintRank(cell) === r))])])
    .filter(({ cell }) => !mineIds.has(cell.id) && !leaseHeld(cell) && !isMergedRepair(cell));
  const leaseSkip = skippedLease.length ? { leaseHeld: skippedLease.slice(0, 20), leaseHeldCount: skippedLease.length } : {};
  // Shared seats may have active writers on other walked boards even when each board is below capacity.
  // Keep those rows in the atomic count; only the current board's waits were classified here.
  const wipGuard: AtomicWipGuard | undefined = (!isCoordinator(seat) || sharedCapacity !== undefined)
    ? {
      ...(sharedCapacity !== undefined ? { sharedCapacity, knownActiveCells: activePrs.map(({ o }) => o.cell), writerOnly: isCoordinator(seat) } : {}),
      versions: deps.walkedVersions ?? [deps.version],
      excludeCells: [
        ...fixtureIds,
        ...mine.filter((c) => waits.get(c.id)).map((c) => c.id),
        ...unmetPredMine.map((c) => c.id),
        ...mergedPrSet,
        ...(sharedCapacity === undefined ? (() => { try { return deps.walkedExcludes?.() ?? []; } catch { return []; } })() : []),
        ...cells.filter((c) => c.status !== 'yellow').map((c) => c.id),
      ],
    }
    : undefined;
  // WORK-NEXT-LEASE-PRECHECK (12-03 10:33–10:47Z: 148 of 269 pulls «lost · lease-held» — every hand ranked the same top cells,
  // swapped the checklist writer, THEN met the nexus lease and moved on, leaving the checklist naming a hand that holds nothing).
  // A lease binds when its holder is the cell's checklist owner/writer, or it started after the cell's last checklist change
  // (the snapshot has not caught up). A lease the checklist has since moved past (holder named nowhere on the cell) is an
  // orphan: the claim takes it over (released for its holder, then acquired) instead of losing to it.
  const leaseBinding = (cell: BoardCell, lease: { readonly seat: string; readonly startedAt: string }): boolean => {
    const holder = ownerSeat(lease.seat);
    if (holder === ownerSeat(cell.owner) || (!!cell.writer?.seat && holder === ownerSeat(cell.writer.seat))) return true;
    const started = Date.parse(lease.startedAt);
    const changed = Date.parse(cell.updatedAt);
    return !Number.isFinite(started) || !Number.isFinite(changed) || started > changed;
  };
  for (const { cell, space, tier } of ordered) {
    let orphanLease: string | undefined;
    if (deps.leaseOf) {
      let lease: { readonly seat: string; readonly startedAt: string } | undefined;
      try { lease = deps.leaseOf(cell); } catch { lease = undefined; }
      if (lease && ownerSeat(lease.seat) !== seat) {
        if (leaseBinding(cell, lease)) { skippedWriter.push(cell.id); continue; } // the empty row names it under single-writer
        orphanLease = ownerSeat(lease.seat);
      }
    }
    const from = unowned(cell.owner) ? null : cell.owner!;
    const lent = space !== null && space !== scope;
    const block = blockOf(cell);
    // WORK-PULL-REACHES-ROSTER — a coordinator-held cell: the hand becomes its writer, the coordinator stays owner.
    const asWriter = !!from && !!deps.setWriter && isCoordinator(ownerSeat(from));
    const priorWriter = asWriter ? cell.writer?.seat?.trim().toUpperCase() ?? null : null;
    const base = !from ? 'work next' : block === 'reoffer' ? `work next · re-offered after block (assignedBy: ${ownerSeat(from)})`
      : isCoordinator(ownerSeat(from)) ? `work next · board cell (assignedBy: ${ownerSeat(from)})` : `work next · lease expired (owner ${ownerSeat(from)})`;
    const withWriter = asWriter ? `${base} · writer (owner stays ${ownerSeat(from)}${priorWriter ? ` · writer ${priorWriter} silent` : ''})` : base;
    const reason = lent ? `${withWriter} · pool.lend ${scope}→${space} (${tier})` : withWriter;
    const result = asWriter
      ? deps.setWriter!(cell.id, { expectedOwner: cell.owner ?? null, expectedWriter: cell.writer?.seat ?? null, to: seat, actor: seat, reason, ...(wipGuard ? { wipGuard } : {}) })
      : deps.swap(cell.id, { expectedOwner: cell.owner ?? null, to: seat, actor: seat, reason, ...(sharedCapacity !== undefined && isCoordinator(seat) ? { selfWriter: true } : {}), ...(wipGuard ? { wipGuard } : {}) });
    if (result.outcome !== 'swapped') {
      if (result.wipConflict) {
        record({ outcome: 'lost', cell: cell.id, why: 'wip-conflict', conflict: result.wipConflict });
        const conflictCell = byId.get(result.wipConflict) ?? cell;
        return { code: 4, cell: conflictCell, line: sharedCapacity === undefined
          ? `WIP 1 — concurrent claim already holds ${result.wipConflict}`
          : `${wipLabel} — claim capacity reached; already holds ${result.wipConflict}` };
      }
      record({ outcome: 'lost', cell: cell.id });
      continue;
    }
    // HAND-TAB-ONE-CONTRACT ⓐ — a coordinator that takes a cell itself also writes it: a coordinator-owned cell with no live
    // writer is «the board», so without this its own claim would be the next hand's board cell at once (MK · UX became
    // coordinators with the one definition). Best effort — a refused writer row leaves the plain owner claim.
    // A lost writer race (a hand took it as the board's cell between the two writes) is a lost claim: the coordinator stays
    // owner, the hand writes it, and the coordinator moves on — never two seats told «yours» (Terra r1 #40809).
    if (sharedCapacity === undefined && !asWriter && deps.setWriter && isCoordinator(seat)) {
      let selfWriter: { outcome: string } | null = null;
      try { selfWriter = deps.setWriter(cell.id, { expectedOwner: seat, expectedWriter: null, to: seat, actor: seat, reason: 'work next · coordinator claim (writer = self)' }); } catch { selfWriter = null; }
      if (selfWriter && selfWriter.outcome !== 'swapped') { record({ outcome: 'lost', cell: cell.id, why: 'writer-raced' }); continue; }
    }
    if (deps.noteLease) {
      let noted: { ok: boolean; holder?: string } = { ok: true };
      try { noted = deps.noteLease(cell, seat, orphanLease ? { takeOverFrom: orphanLease } : undefined); } catch { noted = { ok: true }; }
      if (!noted.ok && noted.holder && noted.holder.toUpperCase() !== seat) {
        record({ outcome: 'lost', cell: cell.id, why: 'lease-held', holder: noted.holder });
        continue;
      }
    }
    if (block) { try { deps.resume?.(cell, seat); } catch { /* the block row only stays open */ } }
    const lend = lent ? { from: scope, to: space!, seat, cell: cell.id, via: 'work-next' as const } : null;
    if (lend) { try { deps.lend?.(lend); } catch { /* observation never blocks a claim */ } }
    const stim = stimulusEvalByCell.get(cell.id);
    const ov = overlapByCell.get(cell.id);
    const fz = freezeKind.get(cell.id);
    record({ outcome: 'claimed', cell: cell.id, from, tier, ...(fz ? { freeze: fz.kind, ...(fz.pr ? { pr: fz.pr } : {}) } : {}), ...(assigned.some(c => c.cell.id === cell.id) ? { assignmentHint: 'DSP' } : {}), leaseUntil: new Date(nowMs + policy.writerLeaseMin * MIN).toISOString(), ...(asWriter ? { writer: seat, ...(priorWriter ? { replaced: priorWriter } : {}) } : {}),
      class: pullClass(cell, policy), ...(rank?.has(cell.id) ? { rosterRank: rank.get(cell.id)! + 1 } : {}), ...(rosterLiftedFor.has(cell.id) ? { rosterLiftedFor: rosterLiftedFor.get(cell.id)! } : {}), ...(reserveHeld ? { reserveHeld } : {}),
      ...(stim ? { stimulus: { area: stim.area, score: Number(stim.score.stimulus.toFixed(4)), threshold: Number(stim.threshold.effective.toFixed(4)), responseRatio: Number(stim.responseRatio.toFixed(4)) } } : {}),
      ...(ov && (ov.decision === 'bundle' || ov.pullScoreFactor < 1) ? { overlap: { decision: ov.decision, ...(ov.match ? { peer: ov.match.peerId, weight: Number(ov.match.weight.toFixed(4)) } : {}), ...(ov.hotArea?.overLimit ? { hotArea: ov.hotArea.area, activeCount: ov.hotArea.activeCount, pullScoreFactor: ov.pullScoreFactor } : {}) } } : {}),
      ...(lend ? { event: 'pool.lend', lend } : {}), ...(waiting.length ? { waiting } : {}), ...skipped, ...leaseSkip });
    return { code: 0, cell, from, line: cellLine(cell), ...(lend ? { lentTo: lend.to } : {}), ...(waiting.length ? { waiting } : {}),
      ...(fz ? { freeze: `동결 중 · PR 수리 일 — ${fz.kind === 'land-repair' ? 'land repair lane' : `adopt ownerless PR #${fz.pr}`} (new cells frozen · eln work freeze status)` } : {}) };
  }
  if (frozen) {
    const seen = [...freezeKind.keys()];
    const breakdown = `new_claim_freeze on${freeze!.line ? ` · ${freeze!.line}` : ''} · repair work seen ${seen.length}${seen.length ? ` (${seen.slice(0, 12).join(',')})` : ''} · claimable ${freezeOrdered.length}`
      + (skippedArea.length ? ` · off-area ${skippedArea.slice(0, 8).join(',')}` : '') + (skippedRequires.length ? ` · requires ${skippedRequires.slice(0, 8).join(' ; ')}` : '')
      + (skippedBusy.length ? ` · busy ${skippedBusy.slice(0, 8).join(' ; ')}` : '') + (skippedWriter.length ? ` · single-writer ${skippedWriter.slice(0, 8).join(',')}` : '')
      + (skippedLease.length ? ` · lease-held ${skippedLease.slice(0, 8).join(',')}` : '') + (skippedBlocked.length ? ` · blocked ${skippedBlocked.slice(0, 8).join(' ; ')}` : '');
    record({ outcome: 'freeze-empty', breakdown, ...(waiting.length ? { waiting } : {}), ...skipped, ...leaseSkip });
    return { code: 3, line: `동결 중 · PR 수리 일 없음 — new cells are frozen (eln work freeze status); no LAND-REPAIR cell or ownerless PR to take (${deps.version})`, breakdown };
  }
  // Describe observed exclusions per cell, including independent missing specifications on
  // coordinator reservations (the selection pipeline short-circuits before needs-spec).
  const exclusions = cells.filter(c => c.status === 'yellow').flatMap(c => {
    const reasons: string[] = [];
    if (c.dispatchKind === 'decision' || c.dispatchKind === 'umbrella') reasons.push(c.dispatchKind);
    if (c.disposition === 'block' || skippedBlocked.some(s => s.startsWith(c.id))) reasons.push('blocked');
    if (skippedCoordinator.includes(c.id)) reasons.push('coordinator-owned');
    if (skippedHold.includes(c.id)) reasons.push('coordinator-hold');
    if (skippedWriter.includes(c.id)) reasons.push('single-writer');
    if (skippedSpec.includes(c.id)) reasons.push('needs-spec');
    else if (!c.doneCriterion?.trim() && (skippedCoordinator.includes(c.id) || skippedHold.includes(c.id))) reasons.push('needs-spec (if released)');
    if (!predecessorsSatisfied(c, new Map(cells.map(x => [x.id, x.status])), externalStatusById)) reasons.push('unmet-predecessors');
    if (c.owner && !writerOf(c) && !isCoordinator(ownerSeat(c.owner)) && ownerSeat(c.owner) !== seat) reasons.push('owner-reservation');
    if (skippedArea.includes(c.id)) reasons.push('off-area');
    if (skippedThreshold.includes(c.id)) reasons.push('below-threshold');
    if (skippedLease.includes(c.id)) reasons.push('lease-held');
    if (skippedMergedRepair.includes(c.id)) reasons.push('merged-repair');
    if (skippedBusy.some(s => s.startsWith(`${c.id}:`))) reasons.push('busy');
    return reasons.length ? [`${c.id}: ${reasons.join(', ')}`] : [];
  });
  const breakdown = emptyBreakdown(cells, { seat, candidates: ordered.length, blocked: cells.filter((c) => { const b = blockOf(c); return b === 'blocked' || b === 'reserved'; }).length,
    waiting: mine.length, judge: isJudge(seat) })
    + (exclusions.length ? ` · excluded ${exclusions.join(' ; ')}` : '')
    + (skippedSpec.length ? ` · needs-spec ${skippedSpec.length} (no done-when — OP sets one)` : '')
    + (skippedArea.length ? ` · off-area ${skippedArea.length} (outside your areas — graphs/policies/seat-roles.yaml)` : '')
    + (skippedCoordinator.length ? ` · coordinator-owned ${skippedCoordinator.length} (owner must release to the pool)` : '')
    + (skippedHold.length ? ` · coordinator-hold ${skippedHold.length} (the coordinator changed it < coordinator_hold_min ago — graphs/policies/work-pull.yaml)` : '')
    + (skippedOverlap.length ? ` · overlap-predecessor ${skippedOverlap.length} (overlapping in-progress feature on another hand)` : '')
    + (skippedThreshold.length ? ` · below-threshold ${skippedThreshold.length} (stimulus ≤ threshold — graphs/policies/work-pull.yaml)` : '')
    + (skippedLease.length ? ` · lease-held ${skippedLease.length} (another worker holds the nexus lease — src/worker/assign.ts)` : '')
    + (skippedLane.length ? ` · off-pool-lane ${skippedLane.length} (mail / incident lane — its lane owner works it · work-pull.yaml ownership.off_pool_lanes)` : '')
    + (skippedRequires.length ? ` · requires ${skippedRequires.length} (needs a capability tag you lack — work-pull.yaml ownership.requires)` : '');
  record({ outcome: 'empty', breakdown, ...(waiting.length ? { waiting } : {}), ...skipped, ...leaseSkip });
  return { code: 3, line: `일감 0 — no READY cell in ${scope} or the pool (${deps.version})`, breakdown };
}

/** Why the pool came back empty — one line the knock and the CLI show (counts, rules only). */
function emptyBreakdown(cells: readonly BoardCell[], input: { seat: string; candidates: number; blocked: number; waiting: number; judge: boolean }): string {
  const yellow = cells.filter((c) => c.status === 'yellow');
  const done = cells.filter((c) => c.status === 'green' || c.status === 'done').length;
  const routed = yellow.filter((c) => c.dispatchKind === 'decision' || c.dispatchKind === 'umbrella').length;
  const ownedByMe = yellow.filter((c) => !unowned(c.owner) && ownerSeat(c.owner) === input.seat).length;
  const unownedN = yellow.filter((c) => unowned(c.owner)).length;
  return `board ${cells.length} · yellow ${yellow.length} · done ${done} · decision/umbrella ${routed} · unowned ${unownedN} · mine waiting ${input.waiting} (held ${ownedByMe})`
    + ` · blocked ${input.blocked} · claimable ${input.candidates} · side ${input.judge ? 'judge' : 'maker'} (other-side, unmet predecessors, waits, skills and live hand leases excluded)`;
}

const safeOrder = (deps: WorkNextDeps): readonly string[] => { try { return deps.priorityOrder?.() ?? []; } catch { return []; } };


/** The space a cell belongs to: coordinator owner = that space · hand owner = the hand's scope · unowned = null (shared). */
export function cellSpace(cell: Pick<BoardCell, 'owner'>, scopeOf: (seat: string) => string, isCoordinator: (seat: string) => boolean): string | null {
  if (unowned(cell.owner)) return null;
  const owner = ownerSeat(cell.owner);
  return isCoordinator(owner) ? owner : scopeOf(owner).toUpperCase();
}

/** Rank of a cell in the OP pulse priority order: index of the first matching entry, else the list length. */
export function priorityIndex(cell: Pick<BoardCell, 'id' | 'title'>, order: readonly string[]): number {
  const hay = `${cell.id} ${cell.title}`.toLowerCase();
  const i = order.findIndex((e) => { const k = e.trim().toLowerCase(); return !!k && (cell.id.toLowerCase() === k || hay.includes(k)); });
  return i < 0 ? order.length : i;
}

export interface PoolCandidate { readonly cell: BoardCell; readonly space: string | null; readonly tier: 'pool-p0' | 'home' | 'borrow' }

/** Claim order for one hand: pool P0/priority (any space) → home board → other spaces' boards. */
export function poolCandidates(cells: readonly BoardCell[], input: { seat: string; scope: string; nowMs: number; scopeOf: (seat: string) => string;
  isCoordinator: (seat: string) => boolean; isJudge: (seat: string) => boolean; lastActiveMs: (seat: string) => number | undefined; waitOf?: (cell: BoardCell) => CellWait | null | undefined;
  priorityOrder: readonly string[]; skills: readonly string[]; hintedToMe?: (cell: BoardCell) => boolean; lanes?: CellLanes;
  policy?: PullPolicy; rosterRank?: ReadonlyMap<string, number>; liveWriter?: (cell: BoardCell) => string | undefined; prProtected?: (cell: BoardCell) => boolean;
  /** ASSIGN-SINGLE-WRITER-AT-DOOR — told of each cell left out because another seat writes it (the caller records it). */
  onHeld?: (cell: BoardCell) => void;
  /** WORK-PULL-CROSS-VERSION-PREDECESSOR — statuses from other release boards so green/done cross-version predecessors pass. */
  externalStatusById?: ReadonlyMap<string, string>;
  /** WORK-NEXT-ALL-ACTIVE-VERSIONS ② — told of each coordinator-held cell left out inside its coordinator hold. */
  onCoordinatorHold?: (cell: BoardCell) => void;
  allowOwnCoordinatorQueue?: boolean;
  /** WIP1-RELEASE-MERGED-LAND-REPAIR — true when `cell` is a `LAND-REPAIR-N` whose PR is already merged. */
  isMergedRepair?: (cell: BoardCell) => boolean;
  onMergedRepair?: (cell: BoardCell) => void;
  /** WORK-CLAIM-FREEZE — only these cells are offered (the board status map still reads every cell). Absent = all. */
  only?: (cell: BoardCell) => boolean }): PoolCandidate[] {
  const policy = input.policy ?? legacy();
  const liveWriter = (c: BoardCell): string | undefined => { try { return input.liveWriter?.(c); } catch { return undefined; } };
  const judgeHand = input.isJudge(input.seat);
  const hinted = (c: BoardCell): boolean => { try { return input.hintedToMe?.(c) === true; } catch { return false; } };
  const have = new Set(input.skills.map((s) => s.trim().toLowerCase()));
  const status = new Map(cells.map((c) => [c.id, c.status]));
  const space = (c: BoardCell): string | null => cellSpace(c, input.scopeOf, input.isCoordinator);
  const eligible = cells
    .filter((c) => c.status === 'yellow' && c.dispatchKind !== 'decision' && c.dispatchKind !== 'umbrella' && c.disposition !== 'block' && !waitingForOrder(c))
    .filter((c) => !input.only || input.only(c))
    .filter((c) => predecessorsSatisfied(c, status, input.externalStatusById))
    .filter((c) => !input.waitOf?.(c))
    .filter((c) => {
      if (input.isMergedRepair?.(c) !== true) return true;
      try { input.onMergedRepair?.(c); } catch { /* observation never blocks a claim */ }
      return false;
    })
    .filter((c) => (c.skills ?? []).every((t) => have.has(t.trim().toLowerCase())))
    // WORK-PULL-REACHES-ROSTER — «[WIP 잔류 …]» never · a cell with a live writer is that writer's (the caller's own one
    // is its WIP / waiting cell, never claimed twice).
    .filter((c) => pullClass(c, policy) !== 'never')
    .filter((c) => {
      // A failed open-PR lookup is not proof that the cell is safe to claim; fail closed to avoid taking a ready-PR cell.
      const held = liveWriter(c) !== undefined || (() => { try { return input.prProtected?.(c) === true; } catch { return true; } })();
      if (held) { try { input.onHeld?.(c); } catch { /* observation never blocks a claim */ } }
      return !held;
    })
    // OP-PULL-HINT: a cell the OP planner hinted to this hand is claimable by it whoever holds it (the planner picked it as
    // «nobody on it» — unowned, a coordinator's, or a gone hand's), the way the old direct assign was.
    .filter((c) => hinted(c) || judgeHand === (!unowned(c.owner) && input.isJudge(ownerSeat(c.owner))))
    .filter((c) => {
      if (unowned(c.owner)) return true;
      const owner = ownerSeat(c.owner);
      if (owner === input.seat && !input.allowOwnCoordinatorQueue) return false;
      // Any space's coordinator-held cell is that space's board — once the coordinator's own hold ran out
      // (WORK-NEXT-ALL-ACTIVE-VERSIONS ② · policy coordinator_hold_min). A hint does not cut the hold short
      // (WORK-NEXT-HINTED-COORD-CELL-PULL E3): the hold is the coordinator's window to shape the cell, hinted or not.
      if (input.isCoordinator(owner)) {
        if (!inCoordinatorHold(c, owner, input.nowMs, policy, ownerSeat)) return true;
        try { input.onCoordinatorHold?.(c); } catch { /* observation never blocks a claim */ }
        return false;
      }
      if (hinted(c)) return true;
      // A hand-owned cell moves only inside its own space, after the lease ran out (lane b: after the 2 h hold).
      return input.scopeOf(owner).toUpperCase() === input.scope && boardLeaseUntilMs(c, input.lastActiveMs(owner), input.lanes, policy.writerLeaseMin) < input.nowMs;
    });
  // The shared order (kit/work-pull comparePull: class → roster rank → priority), then version → age → id.
  const base = (a: BoardCell, b: BoardCell): number => comparePull(a, b, policy, input.rosterRank) || cmpVersion(a.deadlineVersion, b.deadlineVersion)
    || Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || a.id.localeCompare(b.id);
  const order = input.priorityOrder;
  const inPool = (c: BoardCell): boolean => c.priority === 'P0' || priorityIndex(c, order) < order.length;
  const pool = eligible.filter(inPool).sort((a, b) => priorityIndex(a, order) - priorityIndex(b, order) || base(a, b));
  const rest = eligible.filter((c) => !inPool(c));
  const home = rest.filter((c) => { const sp = space(c); return sp === null || sp === input.scope; }).sort(base);
  const borrow = rest.filter((c) => { const sp = space(c); return sp !== null && sp !== input.scope; }).sort(base);
  const tiers = [...pool.map((cell) => ({ cell, space: space(cell), tier: 'pool-p0' as const })), ...home.map((cell) => ({ cell, space: space(cell), tier: 'home' as const })),
    ...borrow.map((cell) => ({ cell, space: space(cell), tier: 'borrow' as const }))];
  // OP's roster rank leads across tiers (stable: unranked cells keep the tier order).
  const r = (c: BoardCell): number => input.rosterRank?.get(c.id) ?? Number.POSITIVE_INFINITY;
  return input.rosterRank?.size ? tiers.sort((a, b) => { const x = r(a.cell); const y = r(b.cell); return x === y ? 0 : x < y ? -1 : 1; }) : tiers;
}

export function appendJsonl(path: string, row: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(row)}\n`);
}
