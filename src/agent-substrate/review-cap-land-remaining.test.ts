import { expect, test } from 'bun:test';
import { decideReviewCapPolicy, REVIEW_CAP_R5_LIMIT } from './review-cap-policy.js';

test('closed r1 at the cap refuses a new head without a landing rereview release', () => {
  const head = 'b'.repeat(40);
  const decision = decideReviewCapPolicy({ pr: '47097', head, previousReviewCount: REVIEW_CAP_R5_LIMIT,
    opAllowlisted: false, r1CoreOpen: false });
  expect(decision.allowed).toBe(false);
  expect(decision.blockedBy).toBe('r5-cap');
});
