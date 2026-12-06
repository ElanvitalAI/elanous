import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { HEAD_B, HEAD_NORMAL, OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

const state = isolateReviewState();

test('REVIEW-DELTA-LOCAL-DIFF: the delta comes from local git when the compare diff endpoint refuses (406) — no delta-diff-unavailable', async () => {
  const root = state.root;
  mkdirSync(join(root, 'review-results'), { recursive: true });
  writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
    pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'],
    reviewInputChars: 100_000, reviewDurationMs: 60_000,
  }));
  const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [],
    requirements: ['DELTA-FINDING 1: FIXED'] } });
  const originalGh = h.deps.gh;
  let ghDiffCalls = 0;
  h.deps.gh = (args, timeoutMs) => {
    if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
      if (args.includes('Accept: application/vnd.github.diff')) { ghDiffCalls += 1; return { status: 1, stdout: '', stderr: 'HTTP 406: diff too large' }; }
      return { status: 0, stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: HEAD_NORMAL }, ahead_by: 1,
        commits: [{ sha: HEAD_B, parents: [{ sha: HEAD_NORMAL }] }] }), stderr: '' };
    }
    const result = originalGh(args, timeoutMs);
    if (args[0] === 'pr' && args[1] === 'view' && result.status === 0
      && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
      return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
    }
    return result;
  };
  const gitCalls: string[] = [];
  h.deps.git = (args) => {
    gitCalls.push(args.join(' '));
    if (args.includes('rev-parse')) return { status: 0, stdout: '', stderr: '' };
    if (args.includes('diff') && args.includes(HEAD_NORMAL) && args.includes(HEAD_B)) return { status: 0, stdout: 'diff --git a/src/x.ts b/src/x.ts\n+change\n', stderr: '' };
    return { status: 1, stdout: '', stderr: 'not in this fixture' };
  };
  const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
  expect(outcome.results[0]).not.toMatchObject({ deltaRefusal: 'delta-diff-unavailable' });
  expect(outcome.failed).toBe(0);
  expect(ghDiffCalls).toBe(0); // the local answer came first — the shared GitHub budget is not spent on the diff
  expect(gitCalls.some((c) => c.includes(`diff --no-color --no-ext-diff ${HEAD_NORMAL} ${HEAD_B}`))).toBe(true);
});
