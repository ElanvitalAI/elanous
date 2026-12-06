// REVIEW-PLACED-FILES-BACK: the land train's review port turns a `self review` stderr «review placement failed: <why>» line into
// its hold reason (12-06: 20 PRs parked on «security-4 review gave no verdict» while every placed review stayed on minim5).
import { expect, test } from 'bun:test';
import { placementFailureOf } from './live.js';

test('the last placement-failure line of the stderr is the reason · none → empty', () => {
  const err = 'warn: x\nreview placement failed: no review file came back from minim5 (remote rc 1)\n  PR 43112: 동일 head 리뷰 결과가 이미 저장되어 있습니다\n';
  expect(placementFailureOf(err)).toBe('review placement failed: no review file came back from minim5 (remote rc 1)');
  expect(placementFailureOf('PR 43112: reviewed\n')).toBe('');
});
