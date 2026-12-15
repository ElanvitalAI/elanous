/**
 * OP-AUTO-WAIVER-EXPIRE (0.4.13 P0 · owner TRAIN-MANAGER · 대표 12-12 06:2x 승인 «(가) 즉시 만료») ⊕ CROWN-ABSENCE-DELEGATION-1215
 * (대표 12-15 11:5x «제 부재중 리뷰 면제 해주세요») — the direct-land graph's waiver node asks this door whether the 대표 absence delegation
 * on file is in force before it stamps an «OP waiver» on a head, and which grant that waiver names.
 *
 *   bun src/land-guard/absence-delegation.ts state   → «ACTIVE <id> until <expires_at>» ⊕ «APPROVED_BY OP(대표 <id> 부재 위임)» rc 0
 *                                                     · «EXPIRED <id> at <expires_at>» / «NOT-YET <id> from <granted_at>» rc 1
 *                                                     · policy unreadable or the row missing = rc 2 (fail closed)
 *   The window edge is the same one review-hold.ts absenceExpiredNeed reads (in force iff granted_at ≤ now < expires_at).
 *   The approvedBy text is built from the row's id here — no grant id is written as a literal anywhere else (a renewed row
 *   renames every new waiver by itself).
 *
 * 세 얼굴: 관측 = the node's stdout lines on the direct-land step ledger ⊕ the waiver file's approvedBy · 판단 근거 =
 * graphs/policies/land-review-hold.yaml require_review.absence_delegation (the one reader: review-hold.ts) · 수복과 인계 = not in
 * force → the node validates only (op-waiver.sh --dry-run · no waiver file, no waiver-ledger row) after the one admission door
 * `eln land review-gate <pr>` admitted the PR.
 */
import { absenceExpiredNeed, loadReviewHoldPolicy, type ReviewHoldPolicy } from '../land-graph/review-hold.js';

export type AbsenceState =
  | { readonly active: true; readonly line: string; readonly approvedBy: string }
  | { readonly active: false; readonly line: string };

/** The «approvedBy» an OP waiver stamped under this delegation carries — named by the policy row's id. */
export function absenceApprovedBy(d: NonNullable<ReviewHoldPolicy['absenceDelegation']>): string {
  return `OP(👑 ${d.id} 부재 위임)`;
}

/** Pure: is the absence delegation in force at `nowMs`? (none on file = not in force). */
export function absenceState(policy: Pick<ReviewHoldPolicy, 'absenceDelegation'>, nowMs: number): AbsenceState {
  const d = policy.absenceDelegation;
  if (!d) return { active: false, line: 'EXPIRED none (no absence delegation on file)' };
  if (absenceExpiredNeed(nowMs, policy) === null) return { active: true, line: `ACTIVE ${d.id} until ${d.expiresAt}`, approvedBy: absenceApprovedBy(d) };
  return nowMs < Date.parse(d.grantedAt)
    ? { active: false, line: `NOT-YET ${d.id} from ${d.grantedAt} — no OP waiver is stamped · the review admission decides` }
    : { active: false, line: `EXPIRED ${d.id} at ${d.expiresAt} — no OP waiver is stamped · the review admission decides` };
}

if (import.meta.main) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== 'state') { console.error('usage: absence-delegation.ts state'); process.exit(2); }
  let policy: ReviewHoldPolicy;
  try { policy = loadReviewHoldPolicy(); } catch (e) { console.log(`STOP absence delegation policy unreadable: ${String(e).slice(0, 160)}`); process.exit(2); }
  const s = absenceState(policy, Date.now());
  console.log(s.line);
  if (s.active) console.log(`APPROVED_BY ${s.approvedBy}`);
  process.exit(s.active ? 0 : 1);
}
