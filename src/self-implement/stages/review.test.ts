// SI-STAGE-REVIEW (0.4.12 P1 · W2 2b): verifies `must-fix 전부 기각 -> pass(warn)`,
// surviving must-fix -> fail(rework), clean pass/warn, reflection failure fail-safe,
// orchestrator bridge, and serializable RunState.review patching via `applyPatch`.
import { describe, expect, test } from 'bun:test';
import { executeOrchestratorReviewStage } from '../orchestrator.js';
import { applyPatch, type RunState, type StageContext } from './context.js';
import type { StagePrior } from './envelope.js';
import { runReviewStage } from './review.js';

const dummyContext = { identity: { runId: 'run-review-test', source: 'explicit' } } as unknown as StageContext;
const dummyPrior = { impl: { round: 1 } } as unknown as StagePrior;

function baseRunState(): RunState {
  return {
    impl: { round: 1, ok: true, summary: null, toolCalls: null, goalOnlyReworkUsed: false, childLlm: null, childLlmReselections: [] },
    gate: { passed: true, deferredToLand: false, testStepExecuted: true, unverified: [], measuredFileCount: 2, envDeficitKind: null, lastUnverifiedKey: null },
    review: { verdict: null, reviewed: null, mustFix: [], shouldFix: [], summary: null, reviewedHeadCommit: null },
    rework: { note: '', judgeNote: '', kind: 'review', history: [], failCounts: [], measured: null, consecutiveUnresolvedBudget: 0 },
    supervisor: { lastVerdict: null, lastReason: null, lastReworkVerdict: null, judgedEffectiveMax: null, lastParsedVerdict: null, lastParsedReason: null },
    findings: {
      roundCount: 0, lastReviewFindings: null, symbolKeyedCount: 0, proseFallbackCount: 0,
      verbatimOccurrences: {}, normalizedFirstSeenRounds: {}, normalizedObservedRoundCounts: {},
      normalizedRepeatCounts: {}, normalizedRepeatedOccurrences: [], citedSymbolOccurrences: {},
    },
    providerErrors: {
      providerErrorCount: 0, credentialFailureCount: 0, failureSequence: 0, lastProviderErrorSeq: 0,
      lastCredentialFailureSeq: 0, lastFailedGateSeq: 0, lastMustFixReviewSeq: 0,
      providerErrorAtLastGate: null, childQueryStatus: 'none', queriedProviderErrorCount: 0, queriedCredentialFailureCount: 0,
    },
    land: {
      resolvedBase: null, mergeApprovalReceived: false, autoMergeAuthorizedBeforeSync: false,
      finishedImplementationAtMainSync: false, preSyncCommit: null, capturedPrNumber: null,
      prAttributionMismatch: false, openPrInvoked: false,
    },
  };
}

describe('SI-STAGE-REVIEW (W2 2b)', () => {
  test('all must-fix findings dismissed by reflection -> pass(warn) with exit=done and RunState.review patch', async () => {
    const out = await executeOrchestratorReviewStage(
      {
        worktreePath: '/tmp/wt-review-1',
        headCommit: 'abcdef123456',
        round: 1,
        runReview: async () => ({
          verdict: 'fail',
          reviewed: true,
          mustFix: ['false positive #1', 'out-of-scope #2'],
          shouldFix: ['optional style tweak'],
          summary: '2 initial findings',
        }),
        reflectMustFix: async ({ mustFix }) => ({
          survivingMustFix: [],
          dismissedMustFix: [...mustFix],
          note: 'both findings verified against code and dismissed',
        }),
      },
      dummyContext,
      dummyPrior,
    );

    expect(out.outcome).toBe('pass');
    expect(out.exit).toBe('done');
    expect(out.result.verdict).toBe('warn');
    expect(out.result.mustFix).toEqual([]);
    expect(out.result.dismissedMustFix).toEqual(['false positive #1', 'out-of-scope #2']);
    expect(out.result.reviewedHeadCommit).toBe('abcdef123456');

    const patched = applyPatch(baseRunState(), out.patch);
    expect(patched.review.verdict).toBe('warn');
    expect(patched.review.reviewed).toBe(true);
    expect(patched.review.mustFix).toEqual([]);
    expect(patched.review.shouldFix).toEqual(['optional style tweak']);
    expect(patched.review.reviewedHeadCommit).toBe('abcdef123456');
  });

  test('surviving must-fix after reflection stays fail (rework)', async () => {
    const out = await executeOrchestratorReviewStage(
      {
        worktreePath: '/tmp/wt-review-2',
        headCommit: '123456abcdef',
        round: 2,
        reviewOutcome: {
          verdict: 'fail',
          mustFix: ['real bug', 'false positive'],
          summary: '1 real bug',
        },
        reflectMustFix: async () => ({
          survivingMustFix: ['real bug'],
          dismissedMustFix: ['false positive'],
        }),
      },
      dummyContext,
      dummyPrior,
    );

    expect(out.outcome).toBe('fail');
    expect(out.exit).toBe('rework');
    expect(out.result.verdict).toBe('fail');
    expect(out.result.mustFix).toEqual(['real bug']);
    expect(applyPatch(baseRunState(), out.patch).review.verdict).toBe('fail');
  });

  test('clean pass/warn exits done and throwing reviewer fails closed', async () => {
    const passOut = await runReviewStage({
      ask: {
        worktreePath: '/tmp/wt-review-pass',
        reviewOutcome: { verdict: 'pass', mustFix: [], shouldFix: [], summary: 'LGTM' },
      },
      context: dummyContext,
      prior: dummyPrior,
    });
    expect(passOut.outcome).toBe('pass');
    expect(passOut.exit).toBe('done');
    expect(passOut.result.verdict).toBe('pass');

    const errOut = await runReviewStage({
      ask: {
        worktreePath: '/tmp/wt-review-err',
        runReview: async () => { throw new Error('reviewer unavailable'); },
      },
      context: dummyContext,
      prior: dummyPrior,
    });
    expect(errOut.exit).toBe('failed');
    expect(errOut.outcome).toBe('review-error');
    expect(errOut.result.reviewed).toBe(false);
  });
});
