import { expect, test } from 'bun:test';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { harness, HEAD_NORMAL, HEAD_B, OPTS, isolateReviewState } from './self-review-cli-test-fixture.js';

isolateReviewState();

test('ordinary review refuses a head that moves during reading', async () => {
  const h = harness();
  const gh = h.deps.gh;
  let head = HEAD_NORMAL;
  let reviewCalls = 0;
  h.deps.gh = (args, timeout) => {
    const json = args.indexOf('--json');
    if (args[1] === 'view' && args[json + 1] === 'headRefOid') {
      return { status: 0, stdout: JSON.stringify({ headRefOid: head }), stderr: '' };
    }
    return gh(args, timeout);
  };
  h.deps.reviewPullRequest = async () => {
    reviewCalls += 1;
    head = HEAD_B;
    return { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true };
  };
  const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true }, h.deps);
  expect(reviewCalls).toBe(1);
  expect(outcome.results[0]).toMatchObject({ reviewed: false, refusal: 'stale-head' });
  expect(outcome.results[0]).not.toHaveProperty('verdict');
});

test('ordinary review accepts a head that stays the same', async () => {
  const h = harness();
  const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true }, h.deps);
  expect(outcome.results[0]).toMatchObject({ reviewed: true, headCommit: '0123456789abcdef0123456789abcdef01234567' });
});

test('ordinary review refuses an unreadable head after reading', async () => {
  const h = harness();
  const gh = h.deps.gh;
  let reviewed = false;
  h.deps.gh = (args, timeout) => {
    const json = args.indexOf('--json');
    if (reviewed && args[1] === 'view' && args[json + 1] === 'headRefOid') {
      return { status: 1, stdout: '', stderr: 'network unavailable' };
    }
    return gh(args, timeout);
  };
  h.deps.reviewPullRequest = async () => {
    reviewed = true;
    return { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true };
  };
  const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true }, h.deps);
  expect(reviewed).toBe(true);
  expect(outcome.results[0]).toMatchObject({ reviewed: false, refusal: 'stale-head' });
  expect(outcome.results[0]).not.toHaveProperty('verdict');
});
