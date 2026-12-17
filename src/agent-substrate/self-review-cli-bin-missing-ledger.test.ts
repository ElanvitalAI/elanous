import { expect, test } from 'bun:test';
import { reviewPullRequest } from './pr-reviewer.js';
import { fileReviewLedgerStore } from '../kit/stage-ledger/review.js';
import { liveReviewFailureBlocks } from '../kit/review-mix/live.js';
import { decideReviewer, loadReviewMixPolicy } from '../kit/review-mix/index.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

const state = isolateReviewState();

test('missing Claude ACP adapter is reported as a missing reviewer binary', async () => {
  const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: false,
    failureReason: 'reviewer-bin-missing: ACP_BIN_BLOCKED(binary-missing)' }] });
  const outcome = await runSelfReviewCliCommand(['5502'], {
    ...OPTS, acp: true, acpBackend: 'claude', json: true,
  }, h.deps);
  expect(outcome.failed).toBe(1);
  expect(outcome.results[0]).toMatchObject({ reviewed: false, reviewErrorCode: 'reviewer-bin-missing' });
}, 180_000);

test('CLI records missing reviewer failures and the next mix blocks Claude', async () => {
  const h = harness();
  h.deps.reviewPullRequest = reviewPullRequest;
  h.deps.makeAcpLlm = () => async () => { throw new Error('reviewer-bin-missing: ACP_BIN_BLOCKED(binary-missing)'); };
  const placedBrain = { reviewer: 'claude-acp' as const, account: 'default' };
  for (const pr of ['5503', '5504', '5505']) {
    const outcome = await runSelfReviewCliCommand([pr], {
      ...OPTS, acp: true, acpBackend: 'claude', json: true, placedBrain,
    }, h.deps);
    expect(outcome.results[0]).toMatchObject({ reviewed: false, reviewErrorCode: 'reviewer-bin-missing' });
  }
  const ledger = fileReviewLedgerStore(state.root).read();
  expect(ledger.ok).toBe(true);
  if (!ledger.ok) throw new Error('review ledger unreadable');
  const failures = ledger.rows.filter(r => r.phase === 'result' && r.meta?.reviewer === 'claude-acp'
    && r.meta?.failed === true && String(r.meta?.failureReason).startsWith('reviewer-bin-missing:'));
  expect(failures).toHaveLength(3);
  const policy = { ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 1 } };
  const blocked = liveReviewFailureBlocks(state.root, policy);
  expect(blocked['claude-acp']).toBe('reviewer-bin-missing');
  const next = decideReviewer({ pr: 5506, policy, signals: {
    codexLevel: null, claude: { account: 'default', home: null, looked: [], unmeasured: false },
    grokUsable: false, weeklyUsableAt: () => false, geminiBlocked: null, failing: blocked,
  } });
  expect(next.primary).toBe('claude-acp');
  expect(next.reviewer).toBe('gemini-acp');
}, 180_000);
