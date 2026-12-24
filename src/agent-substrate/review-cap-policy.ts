import { tryLoadR1EvalPolicy } from '../kit/review-loop/r1-eval.js';

/** The review door's round cap — graphs/policies/review-r1-eval.yaml `round_cap` (REVIEW-TRIAGE-AT-HAND-DOOR · was a literal here).
 *  An unreadable policy keeps the last shipped value (fail-closed: the cap never disappears). */
const ROUND_CAP_WHEN_POLICY_UNREADABLE = 5;
export const REVIEW_CAP_R5_LIMIT: number = tryLoadR1EvalPolicy()?.roundCap ?? ROUND_CAP_WHEN_POLICY_UNREADABLE;

export const REVIEW_CAP_RELEASE_PATHS = [
  'op-waiver',
  'over-cap-reason',
  'main-merge-review-inheritance',
] as const;

export type ReviewCapReleasePath = typeof REVIEW_CAP_RELEASE_PATHS[number];
/** REVIEW-TRIAGE-AT-HAND-DOOR (대표 12-14 19:0x): past the cap a round is admitted while an r1 core of the PR is still open — no person. */
export type ReviewCapRelease = ReviewCapReleasePath | 'r1-core-open' | 'late-finding-confirmation' | 'post-pass-delta' | 'land-rereview';
export type ReviewCapBlocker = 'r5-cap' | 'review-loop-breaker' | 'review-loop-lock-corrupt';

export interface ReviewCapPolicyInput {
  pr: string;
  head: string;
  previousReviewCount: number;
  opAllowlisted: boolean;
  overCapReason?: string;
  priorAuthorization?: boolean;
  capClaimed?: boolean;
  mainMergeReviewInherited?: boolean;
  /** REVIEW-TRIAGE-AT-HAND-DOOR: the PR's r1 evaluation still has an open core (kit/review-loop/r1-eval.ts openR1Core). */
  r1CoreOpen?: boolean;
  confirmationHead?: string;
  confirmationKind?: 'late-finding-confirmation' | 'post-pass-delta';
  landRereviewHead?: string;
  loopBreaker?: { reason: string; head?: string };
}

export interface ReviewCapPolicyDecision {
  incidentId: string;
  allowed: boolean;
  releasePaths: readonly ReviewCapReleasePath[];
  releasePath?: ReviewCapRelease;
  inheritedReviewHead?: string;
  blockedBy?: ReviewCapBlocker;
}

export function reviewCapIncidentId(pr: string, head: string): string {
  const safePr = pr.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'unknown-pr';
  const normalizedHead = /^[0-9a-f]{40}$/i.test(head) ? head.toLowerCase() : 'unpinned';
  return `review-cap:pr-${safePr}:head-${normalizedHead}`;
}

/** One fail-closed decision for the r5 cap and PR-scoped review loop locks. */
export function decideReviewCapPolicy(input: ReviewCapPolicyInput): ReviewCapPolicyDecision {
  const head = input.head.toLowerCase();
  const incidentId = reviewCapIncidentId(input.pr, head);
  const hasWaiver = input.capClaimed === true || input.priorAuthorization === true;
  const hasOverCapRelease = input.opAllowlisted && Boolean(input.overCapReason?.trim());
  const r1CoreOpen = input.r1CoreOpen === true;
  const confirmation = input.previousReviewCount === REVIEW_CAP_R5_LIMIT && input.confirmationHead === head;
  const landRereview = input.landRereviewHead === head && /^[0-9a-f]{40,64}$/i.test(head);
  const releasePath: ReviewCapRelease | undefined = input.mainMergeReviewInherited
    ? 'main-merge-review-inheritance'
    : hasWaiver ? 'op-waiver' : hasOverCapRelease ? 'over-cap-reason'
      : r1CoreOpen && input.previousReviewCount >= REVIEW_CAP_R5_LIMIT ? 'r1-core-open'
      : confirmation ? input.confirmationKind ?? 'late-finding-confirmation' : landRereview ? 'land-rereview' : undefined;
  const canRelease = hasWaiver || hasOverCapRelease;
  // An open core or confirmation releases the round cap (and its own cap lock) only — never a stale-reopen or corrupt loop lock.
  const capRelease = canRelease || r1CoreOpen || confirmation || landRereview;

  if (input.previousReviewCount >= REVIEW_CAP_R5_LIMIT && !input.mainMergeReviewInherited && !capRelease) {
    return { incidentId, allowed: false, releasePaths: REVIEW_CAP_RELEASE_PATHS, blockedBy: 'r5-cap' };
  }

  const lock = input.loopBreaker;
  if (lock) {
    if (lock.reason === 'review-loop-lock-corrupt') {
      return { incidentId, allowed: false, releasePaths: REVIEW_CAP_RELEASE_PATHS, blockedBy: 'review-loop-lock-corrupt' };
    }
    if (lock.reason === 'two-consecutive-stale-reopen-rounds') {
      const sameHead = !/^[0-9a-f]{40}$/i.test(head) || !lock.head || lock.head.toLowerCase() === head;
      if (sameHead && !canRelease && !input.mainMergeReviewInherited) {
        return { incidentId, allowed: false, releasePaths: REVIEW_CAP_RELEASE_PATHS, blockedBy: 'review-loop-breaker' };
      }
    } else if (lock.reason === 'review-cap-exceeded' && !capRelease && !input.mainMergeReviewInherited) {
      return { incidentId, allowed: false, releasePaths: REVIEW_CAP_RELEASE_PATHS, blockedBy: 'review-loop-breaker' };
    } else if (lock.reason !== 'review-cap-exceeded') {
      return { incidentId, allowed: false, releasePaths: REVIEW_CAP_RELEASE_PATHS, blockedBy: 'review-loop-breaker' };
    }
  }

  return {
    incidentId,
    allowed: true,
    releasePaths: REVIEW_CAP_RELEASE_PATHS,
    ...(releasePath ? { releasePath } : {}),
    ...(input.mainMergeReviewInherited ? { inheritedReviewHead: head } : {}),
  };
}
