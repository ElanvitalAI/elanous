import { expect, test } from 'bun:test';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { HEAD_A, HEAD_B, HEAD_NORMAL, OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';
import { liveReviewIo } from '../kit/stage-ledger/review-live.js';
import { recordReviewResult, requestReview } from '../kit/stage-ledger/review.js';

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
    if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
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

for (const scenario of ['adoption', 'missing adoption baseline', 'explicit --since-review wins', 'ordinary PR', 'ledger open FAIL', 'open fail', 'other actor', 'other request']) {
test('automatic delta baseline — ' + scenario, async () => {
  const explicit = scenario === 'explicit --since-review wins';
  const expected = scenario === 'adoption' || explicit ? HEAD_A : HEAD_B;
  const dir = join(state.root, 'review-results');
  mkdirSync(dir, { recursive: true });
  for (const head of scenario === 'missing adoption baseline' ? [HEAD_B] : [HEAD_A, HEAD_B]) {
    const path = join(dir, 'prior-' + head + '.json');
    writeFileSync(path, JSON.stringify({ pr: '5502', headCommit: head, reviewed: true, verdict: scenario === 'open fail' && head === HEAD_B ? 'fail' : 'pass',
      mustFix: scenario === 'open fail' && head === HEAD_B ? ['Prior finding'] : [], reviewInputChars: 100_000, reviewDurationMs: 60_000 }));
    if (head === HEAD_A) utimesSync(path, 1, 1);
  }
  const io = liveReviewIo(state.root)!;
  if (scenario === 'ledger open FAIL') {
    expect(recordReviewResult(io, { pr: 5502, head: HEAD_B, actor: 'reviewer', via: 'other', reviewer: 'reviewer',
      reviewed: true, verdict: 'fail', disposition: 'author-card' }).ok).toBe(true);
  }
  if (scenario !== 'ordinary PR') expect(requestReview(io, { actor: scenario === 'other actor' ? 'other' : 'fleet-conductor',
    reason: scenario === 'other request' ? 'ordinary review' : 'proposal adopted', via: 'other', pr: 5502, head: HEAD_NORMAL, since: explicit ? HEAD_B : HEAD_A }).ok).toBe(true);
  const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
  const calls: string[] = [];
  const gh = h.deps.gh;
  h.deps.gh = (args, timeout) => {
    if (args[0] === 'api' && args[1]?.includes('/compare/')) {
      calls.push(args[1]);
      return { status: 0, stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: expected }, ahead_by: 1,
        commits: [{ sha: HEAD_NORMAL, parents: [{ sha: expected }] }] }), stderr: '' };
    }
    return gh(args, timeout);
  };
  h.deps.git = args => {
    if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_NORMAL}\trefs/heads/feature/review\n`, stderr: '' };
    calls.push(args.join(' '));
    if (args.includes('rev-parse')) return { status: 0, stdout: '', stderr: '' };
    if (args.includes('diff') && args.includes(expected) && args.includes(HEAD_NORMAL))
      return { status: 0, stdout: 'diff --git a/src/x.ts b/src/x.ts\n+change\n', stderr: '' };
    return { status: 1, stdout: '', stderr: 'not in this fixture' };
  };
  const result = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, sinceReview: explicit ? HEAD_A : undefined }, h.deps);
  expect(calls).toContain(`diff --no-color --no-ext-diff ${expected} ${HEAD_NORMAL}`);
  expect(result.failed).toBe(0);
});
}
