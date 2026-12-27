/**
 * REVIEW-ONE-READER-PR-LAND — the one review admission answer for a lander outside the land graph / train.
 *
 * - Why: `eln land review-gate` (seat scripts) answered with the train's reader (src/land-graph/review-hold.ts `reviewAdmission` ·
 *   graphs/policies/land-review-hold.yaml `fail_blocks_security_only` · `proof_blocks_clear_verdict` · waiver rows · PR-own diff carry),
 *   while `pr land`'s review evidence (src/cli/pr-land-overlap-evidence.ts `checkReview`) kept its own «pass|warn ⊕ must-fix 0» rule.
 *   A PR the train admitted (#46280 · PASS with must-fix 1 → admit via clear) was refused at the product landing door, and hands
 *   looped 5–8 review rounds to reach must-fix 0 (대표 12-14 «5라운드까지 갈 이유가 없다»).
 * - What: one computation both doors call — land hold veto → same-head receipt → the live review hold's admission. `review-gate`
 *   prints it; `pr land` asks it only when a review file misses the verdict / must-fix contract (fail closed on any miss).
 */
import { readHolds, reviewHoldOf, vetoFor, type LandDeps, type PrInfo } from './land-graph.js';
import type { LiveReviewHold, ReviewAdmission } from './review-hold.js';

/** The facts the review gate reads besides the PR itself (the land deps of this process). */
export type ReviewGateDeps = Pick<LandDeps, 'stateRoot' | 'receipt' | 'reviewHold' | 'org' | 'judHold'>
  & Partial<Pick<LandDeps, 'cellLink' | 'nameGuard'>>;

/** The review gate's admission for one resolved PR — the exact computation of `eln land review-gate` (null = receipt unverifiable). */
export function reviewGateAdmission(d: ReviewGateDeps, hold: () => LiveReviewHold, pr: PrInfo): ReviewAdmission | null {
  if (pr.state !== 'OPEN') return { admit: false, cls: 'review-required', why: 'PR is not open — not a review admission' };
  const veto = vetoFor(d, readHolds(d.stateRoot), pr);
  if (veto) return { admit: false, cls: 'held', why: `held (${veto})` };
  const receipt = d.receipt(pr.number, pr.head);
  return receipt ? hold().admission(pr, receipt.dir, null) : reviewHoldOf(d, pr, null);
}

/** One PR's review gate read: the PR is resolved now (the land's prNow) · the admission is computed on first ask, then memoized. */
export interface ReviewGateRead {
  readonly pr: PrInfo;
  admission(): ReviewAdmission | null;
  answer(): { readonly result: 'already-landed'; readonly mergeSha: string } | null;
}

/** Resolve the PR through the land deps and hand back the admission as a lazy, memoized read · null = the PR is unreadable. */
export async function readReviewGate(d: ReviewGateDeps & Pick<LandDeps, 'prNow' | 'landedPr'>, prNumber: number, hold: () => LiveReviewHold): Promise<ReviewGateRead | null> {
  const pr = (d.landedPr ? await d.landedPr(prNumber) : null) ?? await d.prNow(prNumber);
  if (!pr) return null;
  let memo: { readonly a: ReviewAdmission | null } | undefined;
  return { pr, answer: () => pr.state === 'MERGED' && pr.mergeSha ? { result: 'already-landed', mergeSha: pr.mergeSha } : null,
    admission: () => (memo ??= { a: reviewGateAdmission(d, hold, pr) }).a };
}

/** The train reader's answer in the shape `pr land`'s review evidence asks for (src/cli/pr-land-overlap-evidence.ts). */
export interface TrainReviewAnswer { readonly admit: boolean; readonly via?: string; readonly cls?: string; readonly why: string }

/**
 * `pr land`'s port over one review gate read: answers only for the same PR at the same head the train resolved — a PR that moved
 * past the pinned head, an unreadable PR, an unverifiable receipt or a thrown read is null (unmeasured · the caller fails closed).
 */
export function trainReviewAdmissionPort(read: ReviewGateRead | null): (pr: number, head: string) => TrainReviewAnswer | null {
  return (pr, head) => {
    if (!read || read.pr.number !== pr || read.pr.head.toLowerCase() !== head.toLowerCase()) return null;
    let a: ReviewAdmission | null;
    try { a = read.admission(); } catch { return null; }
    if (!a) return null;
    return a.admit ? { admit: true, via: a.via, why: a.why } : { admit: false, cls: a.cls, why: a.why };
  };
}
