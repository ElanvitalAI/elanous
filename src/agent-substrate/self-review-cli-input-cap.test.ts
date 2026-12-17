// REVIEW-NO-HARDCODED-REVIEWERS B4 (#47149 r1/r1b) — the rendered review turn's input budget through the REAL self review path
// (runSelfReviewCliCommand → reviewPullRequest input.inputCapBytes): a terra-family `--model` outside the catalog keeps terra's budget
// (review.yaml reviewers.terra.model_pattern · was /\bterra\b/ in code) · another model gets the policy default · a mix lane takes its row's.
import { describe, expect, test } from 'bun:test';
import { loadReviewMixPolicy, reviewerModel } from '../kit/review-mix/index.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

isolateReviewState();
const policy = loadReviewMixPolicy();
// #47149 r1c: independent literals — the old code's budgets (PR46558 REVIEW-INPUT-NO-SILENT-TRUNCATION: terra 1 000 000 · else 200 000),
// so «a terra-family id keeps 1M» is proven apart from the policy; one more line pins that the shipped review.yaml still says the same.
const TERRA_BUDGET = 1_000_000; // source: PR46558 reviewInputCap — terra lane / /\bterra\b/ model
const DEFAULT_BUDGET = 200_000; // source: PR46558 reviewInputCap — every other lane and model

test('the shipped review.yaml budgets are the PR46558 numbers', () => {
  expect([policy.reviewers.terra!.inputCapBytes, policy.inputCapBytes]).toEqual([TERRA_BUDGET, DEFAULT_BUDGET]);
});

describe('REVIEW-NO-HARDCODED-REVIEWERS B4 — the self review path renders with the row budget', () => {
  test('--model gpt-custom-terra (not in the catalog) → terra budget', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    await runSelfReviewCliCommand(['5601'], { ...OPTS, model: 'gpt-custom-terra', json: true }, h.deps);
    expect(h.reviewInputs[0]?.inputCapBytes).toBe(TERRA_BUDGET);
  }, 180_000);
  test('--model <grok\'s catalog model> → the policy default', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    await runSelfReviewCliCommand(['5602'], { ...OPTS, model: reviewerModel('grok', policy), json: true }, h.deps);
    expect(h.reviewInputs[0]?.inputCapBytes).toBe(DEFAULT_BUDGET);
  }, 180_000);
  test('a terra mix lane (the decision\'s reviewer) → terra budget', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    h.deps.envModel = () => undefined;
    h.deps.decideReviewer = (pr) => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {},
      slot: 0, total: 1, fingerprint: 'reviewer=terra · scene', line: '[review-mix] scene', mix: { terra: 1 } } as never);
    await runSelfReviewCliCommand(['5603'], { ...OPTS, reviewerMix: undefined, json: true }, h.deps);
    expect(h.reviewInputs).not.toEqual([]);
    expect(h.reviewInputs.every((i) => i.inputCapBytes === TERRA_BUDGET)).toBe(true);
  }, 180_000);
});
