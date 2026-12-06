import { describe, expect, test } from 'bun:test';
import { executeOrchestratorMainSyncStage, executeOrchestratorRegateStage } from '../orchestrator.js';
import { applyPatch, type RunState, type StageContext } from './context.js';
import {
  evaluateMainSyncOutcome,
  evaluateRegateOutcome,
  runMainSyncStage,
  runRegateStage,
} from './main-sync.js';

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
      resolvedBase: null, mergeApprovalReceived: false, autoMergeAuthorizedBeforeSync: false,
      finishedImplementationAtMainSync: false, preSyncCommit: null, capturedPrNumber: null,
      prAttributionMismatch: false, openPrInvoked: false,
    },
  };
}

const dummyContext = {
  identity: { runId: 'run-mainsync-1', source: 'explicit' as const },
} as unknown as StageContext;

describe('SI-STAGE-MAINSYNC-REGATE (W3 3c)', () => {
  test('llm-resolved routes to regate (exit=done, outcome=regate) and patches RunState.land', async () => {
    const prior = emptyRunState();
    const out = await executeOrchestratorMainSyncStage(
      {
        worktreePath: '/tmp/wt-sync-1',
        mergeTarget: 'origin/main',
        preSyncCommit: 'abc1234',
        runMainSync: async () => ({
          status: 'llm-resolved',
          mergeTarget: 'origin/main',
          preSyncCommit: 'abc1234',
          conflictFiles: ['src/a.ts'],
        }),
      },
      dummyContext,
      prior,
    );

    expect(out.exit).toBe('done');
    expect(out.outcome).toBe('regate');
    expect(out.result.needsRegate).toBe(true);
    expect(out.result.conflictFiles).toEqual(['src/a.ts']);

    const next = applyPatch(prior, out.patch);
    expect(next.land.resolvedBase).toBe('origin/main');
    expect(next.land.finishedImplementationAtMainSync).toBe(true);
    expect(next.land.preSyncCommit).toBe('abc1234');
  });

  test('conflict-unresolved routes to needs-human (outcome=merge-conflict)', async () => {
    const prior = emptyRunState();
    const out = await runMainSyncStage({
      ask: {
        worktreePath: '/tmp/wt-sync-2',
        mergeTarget: 'origin/main',
        syncOutcome: {
          status: 'conflict-unresolved',
          conflictFiles: ['src/a.ts', 'src/b.ts'],
          harvestable: true,
        },
      },
      context: dummyContext,
      prior,
    });

    expect(out.exit).toBe('needs-human');
    expect(out.outcome).toBe('merge-conflict');
    expect(out.result.needsRegate).toBe(false);
    expect(out.result.harvestable).toBe(true);
  });

  test('up-to-date skips regate and routes directly to open-pr', () => {
    expect(evaluateMainSyncOutcome({ status: 'up-to-date' })).toMatchObject({
      exit: 'done',
      outcome: 'open-pr',
      needsRegate: false,
    });
    expect(evaluateMainSyncOutcome({ status: 'default-branch-unresolved' })).toMatchObject({
      exit: 'needs-human',
      outcome: 'merge-conflict',
      needsRegate: false,
    });
  });

  test('regate passes -> open-pr; conflict-resolved integration break -> gate-failed; timeout-only -> needs-human', async () => {
    const prior = emptyRunState();
    const passOut = await executeOrchestratorRegateStage(
      {
        worktreePath: '/tmp/wt-sync-1',
        round: 1,
        runRegate: async () => ({ passed: true, syncStatus: 'llm-resolved', measuredFileCount: 3 }),
      },
      dummyContext,
      prior,
    );
    expect(passOut.exit).toBe('done');
    expect(passOut.outcome).toBe('open-pr');
    const nextPass = applyPatch(prior, passOut.patch);
    expect(nextPass.gate.passed).toBe(true);
    expect(nextPass.gate.measuredFileCount).toBe(3);

    const failOut = await runRegateStage({
      ask: {
        worktreePath: '/tmp/wt-sync-1',
        regateOutcome: { passed: false, syncStatus: 'llm-resolved', exemptionWithheld: true },
      },
      context: dummyContext,
      prior,
    });
    expect(failOut.exit).toBe('failed');
    expect(failOut.outcome).toBe('gate-failed');
    expect(failOut.result.reason).toContain('exemption withheld');

    expect(evaluateRegateOutcome({ passed: false, timeoutOnly: true })).toMatchObject({
      exit: 'needs-human',
      outcome: 'needs-human',
    });
    expect(evaluateRegateOutcome({ passed: false, exempted: true })).toMatchObject({
      exit: 'done',
      outcome: 'open-pr',
    });
    expect(evaluateRegateOutcome({ passed: false, deferredToLand: true })).toMatchObject({
      exit: 'done',
      outcome: 'open-pr',
    });
  });

  test('fails closed on missing worktreePath or callback error', async () => {
    const prior = emptyRunState();
    const badSync = await runMainSyncStage({ ask: { worktreePath: '' }, context: dummyContext, prior });
    expect(badSync.exit).toBe('failed');
    expect(badSync.outcome).toBe('invalid-worktree');

    const badRegate = await runRegateStage({ ask: { worktreePath: ' ' }, context: dummyContext, prior });
    expect(badRegate.exit).toBe('failed');
    expect(badRegate.outcome).toBe('invalid-worktree');
  });
});
