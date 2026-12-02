import { describe, expect, test } from 'bun:test';
import { executeOrchestratorMergeStage, executeOrchestratorOpenPrStage } from '../orchestrator.js';
import { applyPatch, type RunState, type StageContext } from './context.js';
import {
  evaluateMergeOutcome,
  evaluateOpenPrOutcome,
  runMergeStage,
  runOpenPrStage,
} from './open-pr.js';

function emptyRunState(): RunState {
  return {
    impl: { round: 1, ok: true, summary: null, toolCalls: null, goalOnlyReworkUsed: false, childLlm: null, childLlmReselections: [] },
    gate: { passed: true, deferredToLand: false, testStepExecuted: true, unverified: [], measuredFileCount: 1, envDeficitKind: null, lastUnverifiedKey: null },
    review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], summary: 'ok', reviewedHeadCommit: null },
    rework: { note: '', judgeNote: '', kind: 'gate', history: [], failCounts: [], measured: null, consecutiveUnresolvedBudget: 0 },
    supervisor: { lastVerdict: null, lastReason: null, lastReworkVerdict: null, judgedEffectiveMax: null, lastParsedVerdict: null, lastParsedReason: null },
    findings: {
      roundCount: 0, lastReviewFindings: null, symbolKeyedCount: 0, proseFallbackCount: 0,
      verbatimOccurrences: {}, normalizedFirstSeenRounds: {}, normalizedObservedRoundCounts: {},
      normalizedRepeatCounts: {}, normalizedRepeatedOccurrences: [], citedSymbolOccurrences: {},
    },
    providerErrors: {
      providerErrorCount: 0, credentialFailureCount: 0, failureSequence: 0, lastProviderErrorSeq: 0,
      lastCredentialFailureSeq: 0, lastFailedGateSeq: 0, lastMustFixReviewSeq: 0, providerErrorAtLastGate: null,
      childQueryStatus: 'none', queriedProviderErrorCount: 0, queriedCredentialFailureCount: 0,
    },
    land: {
      resolvedBase: 'origin/main', mergeApprovalReceived: false, autoMergeAuthorizedBeforeSync: false,
      finishedImplementationAtMainSync: true, preSyncCommit: 'abc1234', capturedPrNumber: null,
      prAttributionMismatch: false, openPrInvoked: false,
    },
  };
}

const dummyContext = {
  identity: { runId: 'run-openpr-1', source: 'explicit' as const },
} as unknown as StageContext;

describe('SI-STAGE-OPENPR-MERGE (W3 3d)', () => {
  test('open-pr authorized for auto-merge routes to merge and patches RunState.land', async () => {
    const prior = emptyRunState();
    const out = await executeOrchestratorOpenPrStage(
      {
        worktreePath: '/tmp/wt-pr-1',
        branch: 'feat/demo',
        runOpenPr: async () => ({
          opened: true,
          prNumber: 42001,
          prUrl: 'https://github.com/example/repo/pull/42001',
          canAutoMerge: true,
          hasMergeSeam: true,
        }),
      },
      dummyContext,
      prior,
    );

    expect(out.exit).toBe('done');
    expect(out.outcome).toBe('merge');
    expect(out.result.prNumber).toBe(42001);

    const next = applyPatch(prior, out.patch);
    expect(next.land.openPrInvoked).toBe(true);
    expect(next.land.capturedPrNumber).toBe(42001);
    expect(next.land.autoMergeAuthorizedBeforeSync).toBe(true);
  });

  test('open-pr classifies worktree-only, declined, release hold, and human review cleanly', () => {
    expect(evaluateOpenPrOutcome({ opened: false, worktreeOnly: true })).toMatchObject({
      exit: 'done',
      outcome: 'worktree-completed',
    });
    expect(evaluateOpenPrOutcome({ opened: false, prDeclined: true })).toMatchObject({
      exit: 'needs-human',
      outcome: 'pr-declined',
    });
    expect(evaluateOpenPrOutcome({ opened: true, prNumber: 12, releaseHoldPath: 'release/cut.json' })).toMatchObject({
      exit: 'needs-human',
      outcome: 'pr-opened',
    });
    expect(evaluateOpenPrOutcome({ opened: true, prNumber: 12, canAutoMerge: false })).toMatchObject({
      exit: 'done',
      outcome: 'pr-opened',
    });
  });

  test('merge stage: freeze -> hold (needs-human) even if merged flag is false or true', async () => {
    const prior = emptyRunState();
    const held = await executeOrchestratorMergeStage(
      {
        worktreePath: '/tmp/wt-pr-1',
        prNumber: 42001,
        prUrl: 'https://github.com/example/repo/pull/42001',
        runMerge: async () => ({
          merged: false,
          frozen: true,
          freezeReason: 'release freeze window active',
        }),
      },
      dummyContext,
      prior,
    );

    expect(held.exit).toBe('needs-human');
    expect(held.outcome).toBe('hold');
    expect(held.result.frozen).toBe(true);
    expect(held.result.merged).toBe(false);
    expect(held.result.reason).toContain('freeze');

    const next = applyPatch(prior, held.patch);
    expect(next.land.capturedPrNumber).toBe(42001);
    expect(next.land.mergeApprovalReceived).toBe(false);
  });

  test('merge stage classifies merged, merge-ready (mergeByHost), guard-blocked, and failed merge', async () => {
    const prior = emptyRunState();
    const merged = await runMergeStage({
      ask: {
        worktreePath: '/tmp/wt-pr-1',
        prNumber: 42002,
        mergeOutcome: { merged: true, headCommit: 'a'.repeat(40) },
      },
      context: dummyContext,
      prior,
    });
    expect(merged.exit).toBe('done');
    expect(merged.outcome).toBe('merged');
    const nextMerged = applyPatch(prior, merged.patch);
    expect(nextMerged.land.mergeApprovalReceived).toBe(true);

    expect(evaluateMergeOutcome({ merged: false, mergeByHost: true })).toMatchObject({
      exit: 'done',
      outcome: 'merge-ready',
    });
    expect(evaluateMergeOutcome({ merged: false, guardBlocked: true, guardReason: 'docs deletion threshold' })).toMatchObject({
      exit: 'needs-human',
      outcome: 'pr-opened',
    });
    expect(evaluateMergeOutcome({ merged: false })).toMatchObject({
      exit: 'needs-human',
      outcome: 'pr-opened',
    });
  });

  test('fails closed on invalid inputs', async () => {
    const prior = emptyRunState();
    const badPr = await runOpenPrStage({ ask: { worktreePath: '', branch: 'b' }, context: dummyContext, prior });
    expect(badPr.exit).toBe('failed');
    expect(badPr.outcome).toBe('invalid-worktree');

    const badMerge = await runMergeStage({ ask: { worktreePath: '/tmp/wt', prNumber: 0 }, context: dummyContext, prior });
    expect(badMerge.exit).toBe('failed');
    expect(badMerge.outcome).toBe('invalid-pr-number');
  });
});
