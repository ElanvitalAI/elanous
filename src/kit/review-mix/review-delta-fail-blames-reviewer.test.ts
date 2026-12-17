// REVIEW-DELTA-FAIL-BLAMES-REVIEWER: delta-assessment-incomplete/invalid on one PR must never trigger reviewer failure_streak.
// Only that PR is held by review-loop retry exhaustion; other PRs keep the reviewer.
import { afterAll, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { countsReviewRetry, emptyReviewLoopState, pickReviewer, planReviewTick, runKey } from '../review-loop/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../stage-ledger/review.js';
import { stageLedgerPath } from '../stage-ledger/index.js';
import { decideReviewer, loadReviewMixPolicy, type ReviewSignals, type Reviewer } from './index.js';
import { liveReviewDecision, liveReviewFailureBlocks } from './live.js';
import { pinFixedReviewColumn } from './fixed-column.fixture.js';
// REVIEW-SUPPLY-ADAPTIVE: these scenes test the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

const HEAD = 'b'.repeat(40);
const OTHER_HEAD = 'c'.repeat(40);
const START = Date.parse('2026-12-11T15:00:00.000Z');
const ONE_MIN = 60_000;
const OK_SIGNALS: ReviewSignals = {
  codexLevel: 'L0',
  grokUsable: true, weeklyUsableAt: () => true,
  geminiBlocked: null,
  claude: { account: 'default', home: '/tmp/claude-default', looked: [], unmeasured: false },
};

function recordThreeDeltaFailures(root: string, pr: number, reviewer: Reviewer, failureReason: string, baseTime = START): void {
  const store = fileReviewLedgerStore(root);
  const io = { store, policy: loadReviewStagePolicy().policy! };
  for (let i = 0; i < 3; i++) {
    const at = new Date(baseTime + i * ONE_MIN);
    expect(requestReview(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, at).ok).toBe(true);
    expect(recordReviewResult(io, {
      pr,
      head: HEAD,
      actor: 'REVIEW-LOOP',
      via: 'review-loop',
      reviewer,
      reviewed: false,
      verdict: null,
      failed: true,
      failureReason,
    }, at).ok).toBe(true);
  }
}

function readReviewLoopRetryMax(): number {
  const doc = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents/review-loop/agent.yaml'), 'utf8')) as {
    policies?: { retry_max?: number };
  };
  return doc.policies?.retry_max ?? 1;
}

test('same PR hitting delta-assessment-incomplete 3 times blocks 0 reviewers, holds only that PR, and other PRs keep the reviewer', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'review-delta-incomplete-'));
  try {
    const policy = loadReviewMixPolicy();
    const prHeld = 45340;
    const prOther = 45341;
    // Replay 12-11 #45340: three consecutive delta-assessment-incomplete results across the reviewer set.
    recordThreeDeltaFailures(root, prHeld, 'terra', 'failed: delta-assessment-incomplete', START);
    recordThreeDeltaFailures(root, prHeld, 'claude-acp', 'failed: delta-assessment-incomplete', START + 5 * ONE_MIN);
    recordThreeDeltaFailures(root, prHeld, 'gemini-acp', 'failed: delta-assessment-incomplete', START + 10 * ONE_MIN);

    const checkAt = START + 15 * ONE_MIN;
    const blocks = liveReviewFailureBlocks(root, policy, checkAt);
    expect(blocks).toEqual({});

    const otherDecision = liveReviewDecision(prOther, {
      stateRoot: root,
      now: checkAt,
      policy,
      codexLevel: () => 'L0',
      grokUsable: () => true,
      geminiBlocked: () => null,
      loggedIn: () => true,
      // REVIEW-CLAUDE-DEFAULT-1217: an account with no sample is fail-closed — the probe measures it (room left) so only the streak decides
      probe: (account) => ({ account, at: checkAt, status: 'allowed', overage: false, windows: { seven_day: { used: 0.1, resetsAt: checkAt + 86_400_000, status: 'allowed' } } }),
    });
    expect(otherDecision.reviewer).not.toBeNull();
    for (const r of ['terra', 'claude-acp', 'gemini-acp'] as const) {
      if (policy.mix[r] > 0) expect(otherDecision.blocked[r]).toBeUndefined();
      else expect(otherDecision.blocked[r]).not.toContain('failed runs in a row');
    }

    // Only PR #45340 is held via review-loop retry exhaustion; PR #45341 is dispatched normally.
    expect(countsReviewRetry('delta-assessment-incomplete')).toBe(true);
    const state = emptyReviewLoopState();
    const heldKey = runKey(prHeld, HEAD);
    state.retries[heldKey] = 3;
    state.retryFailedAt = { [heldKey]: new Date(START + 12 * ONE_MIN).toISOString() };
    const retryMax = readReviewLoopRetryMax();
    const plan = planReviewTick({
      waits: [
        { pr: prHeld, head: HEAD, since: new Date(START).toISOString() },
        { pr: prOther, head: OTHER_HEAD, since: new Date(START + ONE_MIN).toISOString() },
      ],
      now: new Date(checkAt),
      state,
      runStates: new Map(),
      hasResult: () => false,
      free: 2,
      decide: (pr) => pickReviewer(decideReviewer({ pr, policy, signals: { ...OK_SIGNALS, failing: blocks } }), new Set()),
      policy: {
        overloadStreakMax: 2,
        overloadCoolMin: 15,
        noResultMin: 20,
        retryMax,
        retryExpireMin: 360,
        sameHeadRunMax: 3,
        reviewWaitingMax: 10,
        trainRequestMaxAgeMin: 60,
      },
    });
    expect(plan.held.map(h => h.pr)).toEqual([prHeld]);
    const dispatched = plan.steps.filter(s => s.action === 'review');
    expect(dispatched.map(s => s.pr)).toEqual([prOther]);
    expect((dispatched[0]?.reviewer ?? null) as Reviewer | null).toBe(decideReviewer({ pr: prOther, policy, signals: OK_SIGNALS }).reviewer);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('same PR hitting delta-assessment-invalid 3 times blocks 0 reviewers', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'review-delta-invalid-'));
  try {
    const policy = loadReviewMixPolicy();
    recordThreeDeltaFailures(root, 45340, 'terra', 'failed: delta-assessment-invalid', START);
    expect(liveReviewFailureBlocks(root, policy, START + 5 * ONE_MIN)).toEqual({});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('non-reviewer failure reasons come from policy YAML and genuine reviewer failures still trigger failure_streak', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'review-delta-policy-'));
  try {
    const reviewYaml = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/llm/review.yaml'), 'utf8')) as {
      review?: { blocked?: { non_reviewer_reasons?: string[] } };
    };
    expect(reviewYaml.review?.blocked?.non_reviewer_reasons).toEqual([
      'delta-assessment-incomplete',
      'delta-assessment-invalid',
      'no-verdict-line',
    ]);

    const policy = loadReviewMixPolicy();
    expect(policy.nonReviewerReasons).toEqual(reviewYaml.review?.blocked?.non_reviewer_reasons);
    expect(policy.nonReviewerReasons).toContain('delta-assessment-incomplete');
    expect(policy.nonReviewerReasons).toContain('delta-assessment-invalid');

    recordThreeDeltaFailures(root, 45340, 'terra', 'failed: delta-assessment-incomplete', START);
    // With policy YAML reasons active: 0 blocks.
    expect(liveReviewFailureBlocks(root, policy, START + 5 * ONE_MIN)).toEqual({});
    // Removing delta-assessment-incomplete from policy.nonReviewerReasons blocks terra again (proves policy drives behavior).
    const withoutDelta = {
      ...policy,
      nonReviewerReasons: (policy.nonReviewerReasons ?? []).filter(r => !r.startsWith('delta-assessment-')),
    };
    expect(liveReviewFailureBlocks(root, withoutDelta, START + 5 * ONE_MIN).terra).toContain('3 failed runs in a row');

    // Genuine reviewer failures (not in nonReviewerReasons) still trigger the 60-min streak block.
    const realRoot = mkdtempSync(resolve(tmpdir(), 'review-real-fail-'));
    try {
      recordThreeDeltaFailures(realRoot, 45342, 'gemini-acp', 'failed: reviewer process exit 1', START);
      expect(liveReviewFailureBlocks(realRoot, policy, START + 5 * ONE_MIN)['gemini-acp']).toContain(
        `3 failed runs in a row (last ${new Date(START + 2 * ONE_MIN).toISOString()}) — out ${policy.failureStreak!.blockMin} min`,
      );
    } finally {
      rmSync(realRoot, { recursive: true, force: true });
    }

    // Ledger rows recording delta-assessment-incomplete in top-level `reason` (without meta.failureReason) or mixed case
    // still block 0 reviewers, while a non-boundary prefix collision does not falsely exempt a genuine reviewer crash.
    const reasonOnlyRoot = mkdtempSync(resolve(tmpdir(), 'review-delta-reason-only-'));
    try {
      // Rows written before #45336 (REVIEW-NO-RUN-REASON-REQUIRED) carried only the top-level reason — the writer now refuses such a
      // row, so the legacy rows are laid down as they sit in the ledger.
      const ledgerPath = stageLedgerPath(reasonOnlyRoot, 'review');
      mkdirSync(dirname(ledgerPath), { recursive: true });
      for (let i = 0; i < 3; i++) {
        const at = new Date(START + i * ONE_MIN).toISOString();
        appendFileSync(ledgerPath, JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: `legacy-${i}`, phase: 'result', at, actor: 'REVIEW-LOOP',
          reason: 'failed=delta-assessment-incomplete', path: 'review-loop', subject: `45340@${HEAD}`, outcome: 'lost',
          meta: { state: 'result', via: 'review-loop', pr: 45340, head: HEAD, reviewer: 'terra', reviewed: false, failed: true } }) + '\n');
      }
      recordThreeDeltaFailures(reasonOnlyRoot, 45340, 'claude-acp', 'failed: DELTA-ASSESSMENT-INVALID', START + 5 * ONE_MIN);
      recordThreeDeltaFailures(reasonOnlyRoot, 45343, 'gemini-acp', 'failed: delta-assessment-incomplete-backend-crash', START + 10 * ONE_MIN);
      const blocks = liveReviewFailureBlocks(reasonOnlyRoot, policy, START + 15 * ONE_MIN);
      expect(blocks.terra).toBeUndefined();
      expect(blocks['claude-acp']).toBeUndefined();
      expect(blocks['gemini-acp']).toContain(
        `3 failed runs in a row (last ${new Date(START + 12 * ONE_MIN).toISOString()}) — out ${policy.failureStreak!.blockMin} min`,
      );
    } finally {
      rmSync(reasonOnlyRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
