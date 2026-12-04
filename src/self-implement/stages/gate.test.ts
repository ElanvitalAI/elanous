// SI-STAGE-GATE (0.4.12 P1 · W2 2a): verifies `{ introduced: 0, timedOut: 3 } -> pass`,
// `{ introduced: 2 } -> fail`, env deficit -> needs-human, invalid/error fail-closed,
// orchestrator bridge, and serializable RunState.gate patching via `applyPatch`.
import { describe, expect, test } from 'bun:test';
import { executeOrchestratorGateStage } from '../orchestrator.js';
import { applyPatch, type RunState, type StageContext } from './context.js';
import type { StagePrior } from './envelope.js';
import { evaluateGateVerdict, runGateStage } from './gate.js';

const dummyContext = { identity: { runId: 'run-gate-test', source: 'explicit' } } as unknown as StageContext;
const dummyPrior = { impl: { round: 1 } } as unknown as StagePrior;

function baseRunState(): RunState {
  return {
    impl: { round: 1, ok: true, summary: null, toolCalls: null, goalOnlyReworkUsed: false, childLlm: null, childLlmReselections: [] },
    gate: { passed: null, deferredToLand: false, testStepExecuted: null, unverified: [], measuredFileCount: null, envDeficitKind: null, lastUnverifiedKey: null },
    review: { verdict: null, reviewed: null, mustFix: [], shouldFix: [], summary: null, reviewedHeadCommit: null },
    rework: { note: '', judgeNote: '', kind: 'gate', history: [], failCounts: [], measured: null, consecutiveUnresolvedBudget: 0 },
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

describe('SI-STAGE-GATE (W2 2a)', () => {
  test('{introduced: 0, timedOut: 3} -> pass (done) and patches RunState.gate cleanly', async () => {
    const out = await executeOrchestratorGateStage(
      {
        worktreePath: '/tmp/wt-gate-pass',
        round: 1,
        runGate: async () => ({
          introduced: 0,
          timedOut: 3,
          preExisting: 1,
          measuredFileCount: 4,
          testStepExecuted: true,
        }),
      },
      dummyContext,
      dummyPrior,
    );

    expect(out.outcome).toBe('pass');
    expect(out.exit).toBe('done');
    expect(out.result.passed).toBe(true);
    expect(out.result.introduced).toBe(0);
    expect(out.result.timedOut).toBe(3);
    expect(out.result.unverified).toEqual(['timed-out:3']);

    const patched = applyPatch(baseRunState(), out.patch);
    expect(patched.gate.passed).toBe(true);
    expect(patched.gate.unverified).toEqual(['timed-out:3']);
    expect(patched.gate.measuredFileCount).toBe(4);
    expect(patched.gate.lastUnverifiedKey).toBe('timed-out:3');
  });

  test('{introduced: 2} -> fail (rework) and patches RunState.gate.passed = false', async () => {
    const out = await executeOrchestratorGateStage(
      {
        worktreePath: '/tmp/wt-gate-fail',
        round: 2,
        runGate: async () => ({
          introduced: 2,
          failedTests: ['src/a.test.ts', 'src/b.test.ts'],
          failureSummary: '2 unit regressions',
          measuredFileCount: 5,
        }),
      },
      dummyContext,
      dummyPrior,
    );

    expect(out.outcome).toBe('fail');
    expect(out.exit).toBe('rework');
    expect(out.result.passed).toBe(false);
    expect(out.result.introduced).toBe(2);
    expect(out.result.failedTests).toEqual(['src/a.test.ts', 'src/b.test.ts']);

    const patched = applyPatch(baseRunState(), out.patch);
    expect(patched.gate.passed).toBe(false);
    expect(patched.gate.measuredFileCount).toBe(5);
  });

  test('environment deficit routes to needs-human and throwing/invalid gate outcomes fail closed', async () => {
    const envDef = await runGateStage({
      ask: {
        worktreePath: '/tmp/wt-gate-env',
        gateOutcome: { introduced: 0, envDeficitKind: 'bun-missing' },
      },
      context: dummyContext,
      prior: dummyPrior,
    });
    expect(envDef.exit).toBe('needs-human');
    expect(envDef.outcome).toBe('env-deficit');
    expect(applyPatch(baseRunState(), envDef.patch).gate.envDeficitKind).toBe('bun-missing');

    const bad = evaluateGateVerdict({ introduced: -1 });
    expect(bad.exit).toBe('failed');
    expect(bad.outcome).toBe('invalid-gate-outcome');

    const thrown = await runGateStage({
      ask: {
        worktreePath: '/tmp/wt-gate-err',
        runGate: async () => { throw new Error('runner crashed'); },
      },
      context: dummyContext,
      prior: dummyPrior,
    });
    expect(thrown.exit).toBe('failed');
    expect(thrown.outcome).toBe('gate-error');
    expect(thrown.result.reason).toContain('runner crashed');
  });
});
