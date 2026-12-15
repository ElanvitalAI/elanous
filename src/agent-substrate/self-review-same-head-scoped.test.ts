// REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE (0.4.17 P0) — the review door on a head whose saved verdict is an open-must FAIL.
// 12-16 01:22–01:23 KST two «merge resolution only» re-reviews of #46741 head 51e48979 (r1 FAIL · 3 core musts) ran fresh, saved warn at
// the head's own file and reused the r1 ledger id — the land lost the FAIL. Here: the real CLI door (fixture deps · no network).
import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { HEAD_NORMAL, OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

const testState = isolateReviewState();
const MUST = 'src/relay/member-token-provider.ts: a revoked device token is still accepted (authz)';
const headFile = () => join(testState.root, 'review-results', `pr-5502-${HEAD_NORMAL.slice(0, 12)}.json`);

async function r1Fail(): Promise<string> {
  const first = harness({ review: { verdict: 'fail', reviewed: true, mustFix: [MUST], shouldFix: [] } });
  await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true }, first.deps);
  const saved = readFileSync(headFile(), 'utf8');
  expect(JSON.parse(saved)).toMatchObject({ verdict: 'fail', mustFix: [MUST] });
  return saved;
}

test('C1 · an undeclared same-head re-review keeps the open-must FAIL as its delta base — no assessment saves nothing, the head file is unchanged', async () => {
  const before = await r1Fail();
  const second = harness({ review: { verdict: 'warn', reviewed: true, mustFix: [], shouldFix: ['the merge kept both sides'] } });
  const out = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true }, second.deps);
  expect(second.emitted.some(e => e.event === 'review.same-head-open-must')).toBe(true);
  expect(out.results[0]).toMatchObject({ reviewed: false });
  expect(readFileSync(headFile(), 'utf8')).toBe(before);
});

test('E1 · --scope merge-resolution is saved beside the head verdict (scoped-<kind>-<PR>-<head12>.json) — the head file is unchanged', async () => {
  const before = await r1Fail();
  const scoped = harness({ review: { verdict: 'warn', reviewed: true, mustFix: [], shouldFix: ['the merge kept both sides'] } });
  const out = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, scope: 'merge-resolution' }, scoped.deps);
  expect(out.results[0]).toMatchObject({ reviewed: true, reviewScope: 'merge-resolution' });
  expect(readFileSync(headFile(), 'utf8')).toBe(before);
  const beside = join(testState.root, 'review-results', `scoped-merge-resolution-5502-${HEAD_NORMAL.slice(0, 12)}.json`);
  expect(existsSync(beside)).toBe(true);
  expect(JSON.parse(readFileSync(beside, 'utf8'))).toMatchObject({ reviewScope: 'merge-resolution', headCommit: HEAD_NORMAL });
  expect(scoped.emitted.some(e => e.event === 'review.saved-beside' && e.data.scope === 'merge-resolution')).toBe(true);
});

test('--scope names a policy kind and never rides --full / --since-review', async () => {
  const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] } });
  const bad = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, scope: 'whole-thing' }, h.deps);
  expect(bad).toMatchObject({ failed: 1, results: [{ reviewed: false, refusal: 'review-scope-conflict' }] });
  const full = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, scope: 'merge-resolution', full: true }, h.deps);
  expect(full).toMatchObject({ failed: 1, results: [{ reviewed: false, refusal: 'review-scope-conflict' }] });
  expect(existsSync(headFile())).toBe(false);
});
