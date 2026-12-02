// kit/pin-liveness/kinds — PIN-LIVENESS-ONE (대표 11-29 22:2x): the pin kinds beyond the overlap map and git debris, each as ONE
// `PinSpec` (kind · id · evidence · end ritual) ⊕ a dispose PLAN that names the holder's existing door. The numbers live in
// policy.yaml (or, for a deadline holder that already owns its minutes, `deadlineRule(min)` — see work-pull · hand-pool).
//
// S: draft PRs nobody finishes (225 on 11-29) · work blocks nobody answers (256) · cell leases of hands that died · old registry
//    rows of closed tabs — each held its own «still alive?» rule, or none.
// C: the same three questions for all of them: what is the evidence · how does it fade · which door disposes it.
// Q: where is each kind's answer written once, so a sweep (or a sim) can run them side by side?
// A: here. A plan never acts — the executor (dispose.ts) runs it under the fence with the approval boundary.
//
// 세 얼굴: 관측 = PinVerdict per pin (kind · state · basis) / 판단 근거 = the evidence timestamps below ⊕ policy.yaml /
//          수복과 인계 = the plan's `door` (the existing command that disposes this kind) — never a new door.
import type { PinSpec, PinVerdict } from './index.js';

/** The door each plan hands to — the existing command of that holder. */
export type PinDoor = 'pr-triage' | 'block-resume' | 'lease-return' | 'pool-close' | 'hand-close';
export interface PinPlan { readonly id: string; readonly door: PinDoor; readonly destructive: boolean; readonly why: string }
const idle = (v: PinVerdict): string => `idle ${Math.round(v.idleMin ?? 0)} min (${v.basis})`;

// ── draft PR (self-dev/draft-sweep · class d «nobody finishes») ──────────────────────────────────────────────────────

export interface DraftPrFacts {
  readonly number: number;
  /** last PR update (push · label · comment) */
  readonly updatedMs: number | null;
  /** head commit time */
  readonly headCommitMs: number | null;
  /** the claim comment owner's last activity (its tab / run) */
  readonly claimActivityMs: number | null;
  readonly merged: boolean; readonly closed: boolean;
  /** marked ready for review — no longer a draft pin */
  readonly ready: boolean;
}
export const draftPrSpec: PinSpec<DraftPrFacts> = {
  kind: () => 'draft-pr',
  id: (p) => `draft-pr:#${p.number}`,
  evidence: (p) => [{ source: 'pr-update', atMs: p.updatedMs }, { source: 'head-commit', atMs: p.headCommitMs }, { source: 'claim-activity', atMs: p.claimActivityMs }],
  ended: (p) => (p.merged ? 'merged' : p.closed ? 'closed' : p.ready ? 'ready-for-review' : null),
};
/** An abandoned draft goes to the draft triage door (label stalled → its close rule) — closing a PR is destructive (its branch stays). */
export const planDraftPr = (p: DraftPrFacts, v: PinVerdict): PinPlan => ({ id: v.id, door: 'pr-triage', destructive: true, why: `draft #${p.number} ${idle(v)}` });

// ── work block (kit/work-pull block clock) ───────────────────────────────────────────────────────────────────────────

export interface WorkBlockFacts {
  readonly cell: string; readonly on: string;
  readonly blockedMs: number | null;
  /** the awaited seat answered (reply · cell touch · addressed mail) */
  readonly answered: boolean;
  /** the blocked hand touched the cell again (it resumed) */
  readonly ownerTouchMs: number | null;
}
export const workBlockSpec: PinSpec<WorkBlockFacts> = {
  kind: () => 'work-block',
  id: (b) => `work-block:${b.cell}`,
  evidence: (b) => [{ source: 'block', atMs: b.blockedMs }, { source: 'owner-touch', atMs: b.ownerTouchMs }],
  ended: (b) => (b.answered ? 'answered' : null),
};
/** Unanswered past release → the block stops holding supply: the resume row (non-destructive — the cell and its history stay). */
export const planWorkBlock = (b: WorkBlockFacts, v: PinVerdict): PinPlan => ({ id: v.id, door: 'block-resume', destructive: false, why: `block on ${b.on} unanswered · ${idle(v)}` });

// ── cell lease (kit/work-pull liveWriter) ────────────────────────────────────────────────────────────────────────────

export interface CellLeaseFacts {
  readonly cell: string; readonly seat: string;
  readonly claimMs: number | null; readonly cellChangeMs: number | null; readonly activityMs: number | null; readonly prUpdatedMs: number | null;
  /** the cell went green / was released */
  readonly closed: boolean;
}
export const cellLeaseSpec: PinSpec<CellLeaseFacts> = {
  kind: () => 'cell-lease',
  id: (l) => `cell-lease:${l.cell}`,
  evidence: (l) => [{ source: 'claim', atMs: l.claimMs }, { source: 'cell-change', atMs: l.cellChangeMs }, { source: 'activity', atMs: l.activityMs }, { source: 'pr-update', atMs: l.prUpdatedMs }],
  ended: (l) => (l.closed ? 'cell-closed' : null),
};
/** A dead writer's lease goes back to the pool (the cell itself stays yellow with its evidence — non-destructive). */
export const planCellLease = (l: CellLeaseFacts, v: PinVerdict): PinPlan => ({ id: v.id, door: 'lease-return', destructive: false, why: `${l.seat} on ${l.cell} · ${idle(v)}` });

// ── registry row (seat/hand-pool · closed tabs' old names) ───────────────────────────────────────────────────────────

export interface RegistryRowFacts {
  readonly seat: string;
  /** the latest thing a ledger saw this seat do (cell change · claim · pane idle) */
  readonly lastSeenMs: number | null;
  /** the seat was closed / retired by its owner */
  readonly retired: boolean;
}
export const registryRowSpec: PinSpec<RegistryRowFacts> = {
  kind: () => 'registry-row',
  id: (r) => `registry-row:${r.seat}`,
  evidence: (r) => [{ source: 'last-seen', atMs: r.lastSeenMs }],
  ended: (r) => (r.retired ? 'retired' : null),
};
/** A row with no life past the close window → a close CANDIDATE (closing a seat is destructive: the approval boundary holds it). */
export const planRegistryRow = (r: RegistryRowFacts, v: PinVerdict): PinPlan => ({ id: v.id, door: 'pool-close', destructive: true, why: `${r.seat} ${idle(v)}` });

// ── raised hand (msg/hand-raise-ladder · an open ✋ whose asker left) ─────────────────────────────────────────────────

export interface RaisedHandFacts {
  /** the ✋ mail id */
  readonly id: string;
  /** who raised it · to whom */
  readonly seat: string; readonly to: string;
  readonly raisedMs: number | null;
  /** the asker's own latest activity (its tab · a cell touch · a mail of its own) — it is still waiting */
  readonly askerActivityMs: number | null;
  /** answered on the ladder (msg/hand-raise-ladder handClosedOn) · withdrawn by the asker */
  readonly answered: boolean; readonly withdrawn: boolean;
}
export const raisedHandSpec: PinSpec<RaisedHandFacts> = {
  kind: () => 'raised-hand',
  id: (h) => `raised-hand:${h.id}`,
  evidence: (h) => [{ source: 'raised', atMs: h.raisedMs }, { source: 'asker-activity', atMs: h.askerActivityMs }],
  ended: (h) => (h.answered ? 'answered' : h.withdrawn ? 'withdrawn' : null),
};
/** A ✋ nobody waits for any more → closed with «asker gone» (non-destructive: the mail and its thread stay). */
export const planRaisedHand = (h: RaisedHandFacts, v: PinVerdict): PinPlan => ({ id: v.id, door: 'hand-close', destructive: false, why: `✋ ${h.seat} → ${h.to} · ${idle(v)}` });
