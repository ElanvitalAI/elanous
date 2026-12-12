/**
 * OP-AUTO-WAIVER-EXPIRE (0.4.13 P0 · owner TRAIN-MANAGER · 대표 12-12 06:2x 승인 «(가) 즉시 만료») — the direct-land graph's waiver node
 * asks this door whether the 대표 11-03 absence delegation is still in force before it stamps an «OP waiver» on a head.
 *
 *   bun src/land-guard/absence-delegation.ts state   → «ACTIVE <id> until <expires_at>» rc 0 · «EXPIRED <id> at <expires_at>» rc 1
 *                                                     · policy unreadable or the row missing = rc 2 (fail closed)
 *   The window edge is the same one review-hold.ts absenceExpiredNeed reads (expired iff now ≥ expires_at).
 *
 * 세 얼굴: 관측 = the node's stdout line on the direct-land step ledger · 판단 근거 = graphs/policies/land-review-hold.yaml
 * require_review.absence_delegation (the one reader: review-hold.ts) · 수복과 인계 = expired → the node validates only (op-waiver.sh
 * --dry-run · no waiver file, no waiver-ledger row) after the one admission door `eln land review-gate <pr>` admitted the PR.
 */
import { absenceExpiredNeed, loadReviewHoldPolicy, type ReviewHoldPolicy } from '../land-graph/review-hold.js';

export type AbsenceState = { readonly active: true; readonly line: string } | { readonly active: false; readonly line: string };

/** Pure: is the absence delegation in force at `nowMs`? (none on file = not in force). */
export function absenceState(policy: Pick<ReviewHoldPolicy, 'absenceDelegation'>, nowMs: number): AbsenceState {
  const d = policy.absenceDelegation;
  if (!d) return { active: false, line: 'EXPIRED none (no absence delegation on file)' };
  return absenceExpiredNeed(nowMs, policy) === null
    ? { active: true, line: `ACTIVE ${d.id} until ${d.expiresAt}` }
    : { active: false, line: `EXPIRED ${d.id} at ${d.expiresAt} — no OP waiver is stamped · the review admission decides` };
}

if (import.meta.main) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== 'state') { console.error('usage: absence-delegation.ts state'); process.exit(2); }
  let policy: ReviewHoldPolicy;
  try { policy = loadReviewHoldPolicy(); } catch (e) { console.log(`STOP absence delegation policy unreadable: ${String(e).slice(0, 160)}`); process.exit(2); }
  const s = absenceState(policy, Date.now());
  console.log(s.line);
  process.exit(s.active ? 0 : 1);
}
