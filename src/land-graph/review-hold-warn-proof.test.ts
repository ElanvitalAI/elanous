import { expect, test } from 'bun:test';
import { readReviewProof } from '../kit/review-loop/proof.js';
import { loadReviewHoldPolicy, reviewAdmission, reviewHoldFingerprint, type ReviewHoldFacts, type ReviewRecord } from './review-hold.js';

const policy = { ...loadReviewHoldPolicy(), proofBlocksClearVerdict: true };
const head = 'a'.repeat(40);
const review: ReviewRecord = {
  head, verdict: 'warn', reviewer: 'fixture', at: '2026-12-08T00:00:00Z',
  must: 0, security: 0, proof: { findings: [] }, settled: false,
};
const facts = (row: ReviewRecord): ReviewHoldFacts => ({
  pr: 1, head, title: 'Synthetic PR', labels: [], files: [], landHold: null,
  pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0, scanned: false },
  reviews: [row], waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
});

test.each(['warn', 'pass'])('%s with zero findings clears an unsettled proof', (verdict) => {
  expect(reviewAdmission(facts({ ...review, verdict }), policy)).toMatchObject({ admit: true, via: 'clear' });
});

test.each([
  { must: 1 }, { must: undefined }, { security: 1 }, { security: undefined },
  { verdict: 'fail' }, { proof: readReviewProof({ findings: [{ class: 'core' }] }) }, { proof: { findings: [{ text: 'core defect', class: 'core' as const }] } },
])('unsettled proof outside the exception still blocks (%j)', (overrides) => {
  expect(reviewAdmission(facts({ ...review, ...overrides }), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
});

test('a corrected same-head proof invalidates the cached decision', () => {
  const before = facts({ ...review, proof: { findings: [{ text: 'core defect', class: 'core' }] } });
  const after = facts({ ...review, proof: { findings: [{ text: 'edge follow-up', class: 'edge' }] } });
  expect(reviewHoldFingerprint(before, policy)).not.toBe(reviewHoldFingerprint(after, policy));
});
