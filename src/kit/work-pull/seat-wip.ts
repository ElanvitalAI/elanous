// kit/work-pull/seat-wip — BLOCK-CHURN-AT-DOOR (0.3.40 P0 · Claude OP 11-29 19:5x · SUPPLY-UNBLOCK-2 «구조 쪽»).
//
// S: the block clock (#40858) shipped, yet hands kept opening new blocks inside its 90 min (HAND-09: 30 in 25 min, its own
//    PR's cell among them). Refusing kind=wip-return only moved the same return to kind=decision/question. `eln work next`
//    did not know the author of an open PR already holds work: it handed a hand with no active cell a new cell, and the hand
//    blocked it at once.
// C: WIP 1 counted cells only (owner / live writer). An open PR the hand writes was invisible to the door; the block door
//    judged a return by the kind the hand typed.
// Q: what does the hand already hold, by structure, and when is a block really a return?
// A: one reader both doors share —
//      · {@link prWriterSeat} = the writer seat of an open PR by the land-refusal rule (#40846 refusal-incident resolveOwner:
//        the PR body «작성:» line → the branch rule, policies in graphs/loop-agents/land-steward/policies.yaml `incident:`) —
//        the cell-owner / coordinator fallbacks name nobody here (a PR nobody signed is nobody's WIP)
//      · {@link ownPrCells} = the board cells the caller's own open PRs name (title · branch · «칸:» line)
//      · {@link blockWipRefusal} = `eln work block` refuses, whatever the kind: the cell is named by the hand's own open PR
//        (its WIP) · the hand holds another active cell or own PR cell (a WIP conflict = `eln work release`) · the hand
//        already holds `block.open_blocks_per_hand` unanswered blocks (graphs/policies/work-pull.yaml).
// 세 얼굴: 관측 = work-next.jsonl outcome `wip-pr` ⊕ the refusal line on stderr (exit 2 · no write) · 판단 근거 = PR writer rule ⊕
// board facts (no prose, no regex on the reason) · 수복과 인계 = the hand continues its own PR / releases the cell.
import { loadIncidentPolicy } from '../../land-graph/lane-order.js';
import { resolveOwner, type IncidentPolicy } from '../../land-graph/refusal-incident.js';
import { canonicalSeatId } from '../../msg/msg-store.js';
import { prNamesCell } from '../../steward/space/cell-wait.js';
import { declaresCell, type PullPolicy } from './index.js';

export interface WipPr { readonly number: number; readonly title: string; readonly branch: string; readonly body?: string }
export interface OwnPrCell { readonly pr: number; readonly cell: string }

const upper = (s: string): string => s.trim().toUpperCase();

/** A seat under its current name (msg-store canonicalSeatId · registry aliases) · an unparsable name stays as written. */
export const canonSeat = (s: string): string => { try { return canonicalSeatId(s); } catch { return upper(s); } };

/** The writer seat of an open PR (#40846 resolveOwner · PR body line → branch rule) · undefined = unsigned / no policy. */
export function prWriterSeat(pr: WipPr, p: IncidentPolicy | null): string | undefined {
  if (!p) return undefined;
  const o = resolveOwner({ ...(pr.body !== undefined ? { body: pr.body } : {}), headRef: pr.branch }, p);
  return o.basis === 'pr-body' || o.basis === 'branch' ? upper(o.seat) : undefined;
}

/** The writer policy as the land graph reads it (the land-steward pack · unreadable = null → no PR names a writer). */
export function liveWriterPolicy(): IncidentPolicy | null {
  try { return loadIncidentPolicy(); } catch { return null; }
}

/**
 * The yellow board cells the caller's own open PRs name, PR order kept. `canon` maps an old seat name to its current one
 * (registry aliases · a branch written under a closed name is the renamed hand's).
 */
export function ownPrCells(seat: string, prs: readonly WipPr[], cells: readonly { readonly id: string; readonly status: string }[], p: IncidentPolicy | null,
  canon: (seat: string) => string = upper): OwnPrCell[] {
  const me = canon(upper(seat));
  const out: OwnPrCell[] = [];
  for (const pr of prs) {
    const w = prWriterSeat(pr, p);
    if (!w || canon(w) !== me) continue;
    for (const c of cells) if (c.status === 'yellow' && (prNamesCell(pr, c.id) || declaresCell(pr.body, c.id))) out.push({ pr: pr.number, cell: c.id });
  }
  return out;
}

/** What the hand already holds, as the block door sees it (every fact absent = nothing held). */
export interface SeatWip {
  /** Other ACTIVE cells the hand holds on the board (owner or live writer · not waiting on someone else). */
  readonly heldActive: readonly string[];
  /** Board cells the hand's own open PRs name (any state — the door decides which count). */
  readonly prCells: readonly OwnPrCell[];
  /** Own-PR cells that are active (not waiting on a verdict / receipt / land) — the PR WIP. */
  readonly activePrCells: readonly string[];
  /** Unanswered, unreleased blocks the hand holds on every board, the one on this cell excluded. */
  readonly openBlocksByMe: number;
}

/** `eln work block` — a return dressed as a block, by structure (see the module head) · undefined = the block may stand. */
export function blockWipRefusal(seat: string, cellId: string, wip: SeatWip, p: Pick<PullPolicy, 'blockMaxOpenPerHand'>): string | undefined {
  const me = upper(seat);
  const own = wip.prCells.find((c) => c.cell === cellId);
  if (own) return `work block: ${cellId} is named by your own open PR #${own.pr} — that PR is your WIP, not a wait: continue it (push · pregate --light · gh pr ready). A review / receipt / land wait is the land line's, never a block`;
  const other = wip.heldActive.find((c) => c !== cellId) ?? wip.activePrCells.find((c) => c !== cellId);
  if (other) {
    const pr = wip.prCells.find((c) => c.cell === other);
    return `work block: ${me} already holds ${other}${pr ? ` (your open PR #${pr.pr})` : ''} — blocking ${cellId} for a WIP conflict is a return, not a wait: run \`eln work release ${cellId}\` and continue ${other}`;
  }
  const cap = p.blockMaxOpenPerHand;
  if (cap !== null && wip.openBlocksByMe >= cap) return `work block: ${me} already holds ${wip.openBlocksByMe} unanswered blocks (max ${cap} · graphs/policies/work-pull.yaml block.open_blocks_per_hand) — one cell: the one you were doing. Run \`eln work release ${cellId}\` or wait for an answer`;
  return undefined;
}
