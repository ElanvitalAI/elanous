// PULL-CLAIMABLE-WAITING (live 11-25 18:2x · rail 30: hands idle again right after waking, 0 `eln work next` in 15 min) —
// when is a yellow cell «waiting» (no own move possible) rather than «active work»? Structured facts only, never prose:
//   the cell's open non-draft PR (title or branch names the cell id) on its CURRENT head is
//     · HOLD verdict                         → 'hold'
//     · PASS verdict (train lands it)        → 'awaiting-land'
//     · green receipt, no verdict yet (JUD)  → 'awaiting-verdict'
//     · no receipt yet (RES pregate slot)    → 'awaiting-receipt'
//   A red receipt or a FAIL verdict is NOT waiting — the owner has work (fix and push). A draft PR is the owner's own work.
//   STEWARD-READY-LANES (11-28 · steward:hq agreement 72% → 11% after #40627): with no open PR left, the green-triage lane
//   of the cell (`eln release checklist green-triage` · release-loop/green-triage.ts) decides —
//     · lane a «judge now» (a cited PR merged on origin/main ⊕ a receipt for it) → 'awaiting-judge': JUD signs it (judge-
//       butler · R3), no hand has a move. 11-28 01:00Z the HQ planner paired JUDGE-GATE-MISCLASS-FIX / COORD-RIGHTS-INVENTORY.
//     · lane b «produce evidence» (merged, no receipt) is hand work, given ONCE: a hand that got it keeps it for the
//       steward's stall clock (graphs/policies/steward-hq.yaml stall_min · not the 45-min lease) — 11-28
//       CAPSULE-A1-POLICY drew 3 hands in 40 min.
// Consumers: `eln work next` (a waiting cell does not count toward WIP 1, and is never offered as READY) · the 행정관 R1
// (a hand whose every cell waits is woken with «take work next», not on its own cell) · the hand drive (goal-drive.ts).
//
// 세 얼굴: 관측 = the reason string rides on the work-next ledger row and the R1 row · 판단 근거 = PR ⊕ receipt ⊕ verdict
// (same sources the steward already reads) · 수복과 인계 = when the verdict/receipt lands the cell is active again and
// `eln work next` hands it back first (exit 4 = continue your own cell).

import { BINDING_UNKNOWN_WHY } from '../../land-graph/binding-unknown.js';

export type CellWait = 'hold' | 'awaiting-land' | 'awaiting-verdict' | 'awaiting-receipt' | 'awaiting-judge';

/** green-triage lanes that change «ready for a hand»: judge = lane a (JUD signs) · evidence = lane b (one hand). Lane c
 *  (supply) is the default and is not stored. */
export type HandLane = 'judge' | 'evidence';
export interface CellLanes {
  /** cell id → lane (lane c not stored). */
  readonly cells: Readonly<Record<string, HandLane>>;
  /** A lane-b cell given to a hand stays with it this long past the latest of its change / the owner's activity — the
   *  policy pack's stall clock (steward-hq.yaml stall_min), not the 45-min lease. Absent = the plain lease. */
  readonly holdMin?: number;
}

export interface WaitPr { readonly number: number; readonly head: string; readonly branch: string; readonly title: string; readonly draft: boolean; readonly body?: string; readonly updatedAt?: string }
export interface WaitReceipt { readonly pr: number; readonly head12: string; readonly status: string }
export interface WaitVerdict { readonly pr: number; readonly head12: string; readonly kind: string; readonly verdict: string }
export interface WaitFacts {
  readonly prs: readonly WaitPr[]; readonly receipts: readonly WaitReceipt[]; readonly verdicts: readonly WaitVerdict[];
  /** green-triage lanes by cell id (absent = unknown → no lane rule: the pre-lane behaviour). */
  readonly lanes?: CellLanes;
  /** WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO — freshness of `prs` (absent = fresh / unknown source: the pre-fix reading). */
  readonly prFacts?: import('../../kit/work-pull/stale-pr-facts.js').PrFactsState;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// One cell is asked of every open PR in a row: its pattern is made once, not once a PR.
let lastToken: { cellId: string; token: RegExp } | undefined;

/** Does this PR carry this cell? The cell id as a whole token (case-insensitive) in the title or the branch. */
export function prNamesCell(pr: Pick<WaitPr, 'title' | 'branch'>, cellId: string): boolean {
  if (lastToken?.cellId !== cellId) lastToken = { cellId, token: new RegExp(`(^|[^A-Za-z0-9-])${escape(cellId)}($|[^A-Za-z0-9-])`, 'i') };
  const { token } = lastToken;
  return token.test(pr.title) || token.test(pr.branch);
}

/** Why the cell waits on someone else, or null (the owner can move it / no PR facts). */
export function cellWaitOf(cellId: string, facts: WaitFacts): CellWait | null {
  const prs = facts.prs.filter((pr) => !pr.draft && prNamesCell(pr, cellId));
  // No open PR of the cell: lane a waits on JUD — unless the owner has a draft PR of it open (its own work).
  if (!prs.length) return facts.lanes?.cells[cellId] === 'judge' && !facts.prs.some((pr) => pr.draft && prNamesCell(pr, cellId)) ? 'awaiting-judge' : null;
  const waits = prs.map((pr): CellWait | null => {
    const head12 = pr.head.slice(0, 12);
    const verdicts = facts.verdicts.filter((v) => v.pr === pr.number && v.head12 === head12);
    if (verdicts.some((v) => v.kind === 'hold' || v.verdict.toLowerCase() === 'hold')) return 'hold';
    if (verdicts.some((v) => v.verdict.toLowerCase() === 'pass')) return 'awaiting-land';
    if (verdicts.length) return null; // FAIL / changes requested on this head → the owner fixes
    const receipts = facts.receipts.filter((r) => r.pr === pr.number && r.head12 === head12);
    if (!receipts.length) return 'awaiting-receipt';
    return receipts.some((r) => /PASS/.test(r.status)) ? 'awaiting-verdict' : null;
  });
  // Any PR of the cell with owner work left (red) makes the cell active.
  if (waits.some((w) => w === null)) return null;
  return waits[0]!;
}

/** Lease minutes for a hand holding this cell: a lane-b cell holds `lanes.holdMin`, everything else `leaseMinutes`. */
export const handLeaseMinutes = (cellId: string, lanes: CellLanes | undefined, leaseMinutes: number): number =>
  (lanes?.cells[cellId] === 'evidence' && lanes.holdMin !== undefined ? Math.max(leaseMinutes, lanes.holdMin) : leaseMinutes);

/** WORK-NEXT-UNBOUND-MERGED-WAITS (12-03 20:3x · 27 hands idle, every `work next` = exit 4 on a merged cell): a lane-c row whose
 *  every cited merged PR is only «binding unknown» (the judge butler's PR-meta cache reads PRs of its CURRENT board only, so a
 *  merged cell parked on a later board is never bound) is not supply — its next move is the butler's read, not a hand's. It
 *  waits on the judge (lane a) instead of being handed back as WIP 1 to its last writer, or re-offered to the pool by the block
 *  clock (BUS-EVENT-SOURCED-MEMORY: three hands re-verified the same merged PR, 6 pass each, then parked it again). */
function awaitsBinding(row: { readonly mergedPrs?: readonly number[]; readonly notMine?: readonly string[] }): boolean {
  return !row.mergedPrs?.length && !!row.notMine?.length && row.notMine.every((why) => why.includes(BINDING_UNKNOWN_WHY));
}

/** green-triage → the lanes (lane a ⊕ lane b ids · lane c not stored · a lane-c row awaiting the butler's binding read = lane a)
 *  ⊕ the lane-b hold. */
export function lanesOfTriage(rows: { readonly judge: readonly { readonly id: string }[]; readonly evidence: readonly { readonly id: string }[]; readonly supply?: readonly { readonly id: string; readonly mergedPrs?: readonly number[]; readonly notMine?: readonly string[] }[] }, holdMin?: number): CellLanes {
  const cells: Record<string, HandLane> = {};
  for (const r of rows.supply ?? []) if (awaitsBinding(r)) cells[r.id] = 'judge';
  for (const r of rows.evidence) cells[r.id] = 'evidence';
  for (const r of rows.judge) cells[r.id] = 'judge';
  return { cells, ...(holdMin !== undefined ? { holdMin } : {}) };
}

// PR-DONE (CEO 11-27 07:3x · revised 07:5x OPS-RULES «처리량 정책 개정 11-27» ①②): the land line owns the receipt and the
// main merge. A hand's «done» is the PR handed off — its branch pushed and its worktree clean (pregate's AUTHOR_TREE_DIRTY
// rule: an author tree with uncommitted changes means the pushed head is not the author's tree). That is the hand's only
// closing duty: `eln work next` answers exit 4 with «commit/push or clean» until it holds; a missing receipt or a branch
// behind main never blocks — the cell is «handed to the land line».
export interface AuthorTree { readonly path: string; readonly dirty: boolean; readonly unpushed: number }

/** The hand's closing move for this cell, or null (every PR of the cell is pushed from a clean tree — handed off).
 *  `treeOf(branch)` = the author's local worktree of the PR branch (null = none here / unknown → never blocks). */
export function prDoneTodo(cellId: string, facts: Pick<WaitFacts, 'prs'>, treeOf: (branch: string) => AuthorTree | null): { readonly pr: number; readonly why: 'dirty' | 'unpushed'; readonly line: string } | null {
  for (const pr of facts.prs.filter((p) => !p.draft && prNamesCell(p, cellId))) {
    let tree: AuthorTree | null = null;
    try { tree = treeOf(pr.branch); } catch { tree = null; }
    if (!tree) continue;
    if (tree.dirty) return { pr: pr.number, why: 'dirty', line: `PR #${pr.number}: your worktree ${tree.path} has uncommitted changes — commit and push (or clean it)` };
    if (tree.unpushed > 0) return { pr: pr.number, why: 'unpushed', line: `PR #${pr.number}: ${tree.unpushed} commit(s) on ${pr.branch} not pushed — git push` };
  }
  return null;
}
