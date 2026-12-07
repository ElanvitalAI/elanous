import { describe, expect, test } from 'bun:test';
import { loadReviewMixPolicy, reviewerModel } from '../kit/review-mix/index.js';
import { defaultAcpReviewTimeoutSec } from './acp-reviewer.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

isolateReviewState();

describe('ACP-REVIEW-DEFAULT-MODEL-PIN — no-model --acp backend default pin', () => {
  // Each CLI run spawns real `git` in hot-record-live, so one run costs ~15-30s — one test per run, generous timeout.
  test('no-model claude pins the claude-acp policy lane model', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, acp: true, acpBackend: 'claude', json: true }, h.deps);
    const policyModel = reviewerModel('claude-acp', loadReviewMixPolicy());
    expect(h.made()).toEqual({ api: 0, acp: 1 });
    expect(h.acpLlmOpts[0]?.backend).toBe('claude');
    expect(h.acpLlmOpts[0]?.model).toBe(policyModel);
    expect(outcome.failed).toBe(0);
    expect(outcome.results[0]).toMatchObject({ reviewed: true, invalid: false, respondedModel: policyModel,
      requestedEngine: 'claude', respondedEngine: 'claude' });
  }, 180_000);

  test('no-model agy pins the gemini-acp policy lane model', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, acp: true, acpBackend: 'agy', json: true }, h.deps);
    const policyModel = reviewerModel('gemini-acp', loadReviewMixPolicy());
    expect(h.acpLlmOpts[0]?.backend).toBe('agy');
    expect(h.acpLlmOpts[0]?.timeoutMs).toBe(600_000);
    expect(h.acpLlmOpts[0]?.model).toBe(policyModel);
    expect(outcome.results[0]).toMatchObject({ reviewed: true, invalid: false, respondedModel: policyModel,
      requestedEngine: 'gemini', respondedEngine: 'gemini' });
  }, 180_000);

  test('the claude reviewer-mix lane also sends its policy model to the ACP selector', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    h.deps.envModel = () => undefined;
    const outcome = await runSelfReviewCliCommand(['31003'], { ...OPTS, json: true,
      reviewerMix: { sol: 0, claude: 1, glm: 0 } }, h.deps);
    const policyModel = reviewerModel('claude-acp', loadReviewMixPolicy());
    expect(h.acpLlmOpts).toEqual([expect.objectContaining({ backend: 'claude', model: policyModel })]);
    expect(outcome.failed).toBe(0);
    expect(outcome.results[0]).toMatchObject({ reviewed: true, invalid: false, respondedModel: policyModel,
      requestedEngine: 'claude', respondedEngine: 'claude', reviewerMixSelectedLane: 'claude' });
  }, 180_000);

  test('explicit --acp-model overrides byte-for-byte', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    await runSelfReviewCliCommand(['5502'], { ...OPTS, acp: true, acpBackend: 'claude', acpModel: 'opus', json: true }, h.deps);
    expect(h.acpLlmOpts[0]).toMatchObject({ backend: 'claude', model: 'opus' });
  }, 180_000);

  test('unrelated backend gets no pin and no claude model leaked', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    await runSelfReviewCliCommand(['5502'], { ...OPTS, acp: true, acpBackend: 'grok', json: true }, h.deps);
    expect(h.acpLlmOpts[0]).toEqual({ backend: 'grok', timeoutMs: defaultAcpReviewTimeoutSec('grok') * 1000 });
  }, 180_000);

  test('responder selection reports the pinned model back into provenance', async () => {
    const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }] });
    const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, acp: true, acpBackend: 'claude', acpModel: 'opus', json: true }, h.deps);
    expect(outcome.results[0]).toMatchObject({ reviewed: true, reviewRoute: 'acp', respondedModel: 'opus' });
    expect(String(outcome.results[0]?.model)).toBe('acp:claude/opus');
  }, 180_000);
});
