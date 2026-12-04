import { describe, expect, test } from 'bun:test';
import { executeOrchestratorReworkDecideStage } from '../orchestrator.js';
import { applyPatch, type RunState, type StageContext } from './context.js';
import { evaluateReworkDecision, runReworkDecideStage } from './rework-decide.js';

function emptyRunState(): RunState {
  return {
    impl: {
      round: 1,
      ok: true,
      summary: null,
      toolCalls: null,
      goalOnlyReworkUsed: false,
      childLlm: null,
      childLlmReselections: [],
    },
    gate: {
      passed: false,
      deferredToLand: false,
      testStepExecuted: true,
      unverified: [],
      measuredFileCount: 1,
      envDeficitKind: null,
      lastUnverifiedKey: null,
    },
    review: {
      verdict: null,
      reviewed: null,
      mustFix: [],
      shouldFix: [],
      summary: null,
      reviewedHeadCommit: null,
    },
    rework: {
      note: '',
      judgeNote: '',
      kind: 'gate',
      history: [],
      failCounts: [],
      measured: null,
      consecutiveUnresolvedBudget: 0,
    },
    supervisor: {
      lastVerdict: null,
      lastReason: null,
      lastReworkVerdict: null,
      judgedEffectiveMax: null,
      lastParsedVerdict: null,
      lastParsedReason: null,
    },
    findings: {
      roundCount: 0,
      lastReviewFindings: null,
      symbolKeyedCount: 0,
      proseFallbackCount: 0,
      verbatimOccurrences: {},
      normalizedFirstSeenRounds: {},
      normalizedObservedRoundCounts: {},
      normalizedRepeatCounts: {},
      normalizedRepeatedOccurrences: [],
      citedSymbolOccurrences: {},
    },
    providerErrors: {
      providerErrorCount: 0,
      credentialFailureCount: 0,
      failureSequence: 0,
      lastProviderErrorSeq: 0,
      lastCredentialFailureSeq: 0,
      lastFailedGateSeq: 0,
      lastMustFixReviewSeq: 0,
      providerErrorAtLastGate: null,
      childQueryStatus: 'none',
      queriedProviderErrorCount: 0,
      queriedCredentialFailureCount: 0,
    },
    land: {
      resolvedBase: null,
      mergeApprovalReceived: false,
      autoMergeAuthorizedBeforeSync: false,
      finishedImplementationAtMainSync: false,
      preSyncCommit: null,
      capturedPrNumber: null,
      prAttributionMismatch: false,
      openPrInvoked: false,
    },
  };
}

const dummyContext = {
  identity: { runId: 'run-rework-decide-1', source: 'explicit' as const },
} as unknown as StageContext;

describe('SI-STAGE-REWORK-DECIDE (W2 2c)', () => {
  test('EXTEND verdict increases effectiveMax within hardCap and returns rework with valid StatePatch', async () => {
    const prior = emptyRunState();
    const out = await runReworkDecideStage({
      ask: {
        round: 1,
        baseMaxRework: 2,
        hardCap: 6,
        kind: 'gate',
        note: 'introduced test failure in foo.test.ts',
        judgeNote: '- foo.test.ts: expected 2 got 1',
        failCounts: [3, 1],
        history: ['round 0: 3 failures'],
        recordHistory: true,
        diagnosis: 'BUDGET: EXTEND\nREASON: fail count dropped from 3 to 1\nFix the remaining edge case.',
      },
      context: dummyContext,
      prior,
    });

    expect(out.exit).toBe('rework');
    expect(out.outcome).toBe('extended-rework');
    // adaptive extends 2 -> 3 (fail count decreased), EXTEND adds +1 -> 4
    expect(out.result.effectiveMax).toBe(4);
    expect(out.result.judgedEffectiveMax).toBe(4);
    expect(out.result.verdict).toBe('EXTEND');
    expect(out.result.cleanedDiagnosis).toBe('Fix the remaining edge case.');
    expect(out.result.nextHistory.length).toBe(2);

    const next = applyPatch(prior, out.patch);
    expect(next.supervisor.lastVerdict).toBe('EXTEND');
    expect(next.supervisor.judgedEffectiveMax).toBe(4);
    expect(next.rework.consecutiveUnresolvedBudget).toBe(0);
    expect(next.rework.history.length).toBe(2);
  });

  test('SUFFICIENT on review proceeds immediately (exit=done, outcome=proceed)', async () => {
    const prior = emptyRunState();
    const out = await runReworkDecideStage({
      ask: {
        round: 1,
        baseMaxRework: 2,
        kind: 'review',
        note: 'remaining review nit only',
        diagnosis: 'BUDGET: SUFFICIENT\nREASON: all substantive findings addressed',
      },
      context: dummyContext,
      prior,
    });

    expect(out.exit).toBe('done');
    expect(out.outcome).toBe('proceed');
    expect(out.result.stop).toBe(true);
    expect(out.result.budgetExit).toBe('proceed');
    const next = applyPatch(prior, out.patch);
    expect(next.supervisor.lastReworkVerdict).toBe('SUFFICIENT');
  });

  test('UNCONVERGEABLE with prior rounds stops as needs-human; without prior rounds continues safely', async () => {
    const prior = emptyRunState();
    const blocked = await runReworkDecideStage({
      ask: {
        round: 2,
        baseMaxRework: 3,
        kind: 'review',
        note: 'same finding repeated across rounds',
        history: ['round 1 finding', 'round 2 finding'],
        diagnosis: 'BUDGET: UNCONVERGEABLE\nREASON: identical defect repeated',
      },
      context: dummyContext,
      prior,
    });
    expect(blocked.exit).toBe('needs-human');
    expect(blocked.outcome).toBe('unconvergeable');
    expect(blocked.result.stop).toBe(true);
    expect(blocked.result.budgetExit).toBe('blocked');

    const guarded = await runReworkDecideStage({
      ask: {
        round: 1,
        baseMaxRework: 3,
        kind: 'review',
        note: 'first round finding',
        history: [],
        diagnosis: 'BUDGET: UNCONVERGEABLE\nREASON: claimed repeat without prior history',
      },
      context: dummyContext,
      prior,
    });
    expect(guarded.exit).toBe('rework');
    expect(guarded.result.stop).toBe(false);
    expect(guarded.result.applied).toBe(false);
  });

  test('reclassifies impossible-evidence UNCONVERGEABLE into CONTRACT-CONFLICT and preserves relaxation', async () => {
    const prior = emptyRunState();
    const out = await runReworkDecideStage({
      ask: {
        round: 2,
        baseMaxRework: 2,
        kind: 'review',
        note: '[changed-test-evidence] verdict=unproved missing-at-base for new module',
        history: ['round 1', 'round 2'],
        diagnosis: 'BUDGET: UNCONVERGEABLE\nREASON: no red witness on base\nTARGET: goal.md\nEXPECTED: base fails\nREPLACEMENT: new file test passes',
      },
      context: dummyContext,
      prior,
    });

    expect(out.exit).toBe('rework');
    expect(out.outcome).toBe('contract-conflict');
    expect(out.result.impossibleEvidenceReclassified).toBe(true);
    expect(out.result.verdict).toBe('CONTRACT-CONFLICT');
    expect(out.result.contractConflictDisposition).toBe('first-observed');
    expect(out.result.contractConflictRelaxation).toEqual({
      target: 'goal.md',
      expected: 'base fails',
      replacement: 'new file test passes',
    });
  });

  test('two consecutive unresolved classifications force UNCONVERGEABLE even under shadowStop', () => {
    const eval1 = evaluateReworkDecision({
      round: 1,
      baseMaxRework: 3,
      hardCap: 6,
      kind: 'gate',
      note: 'fail',
      judgeNote: 'fail',
      failCounts: [2],
      reviewFindingHistory: [],
      history: ['round 0', 'round 1'],
      recordHistory: false,
      priorJudgedEffectiveMax: null,
      previousVerdict: null,
      priorConsecutiveUnresolvedBudget: 0,
      shadowStop: true,
      gateBaselineOnly: false,
      unresolvedClassification: true,
    });
    expect(eval1.exit).toBe('rework');
    expect(eval1.result.consecutiveUnresolvedBudget).toBe(1);

    const eval2 = evaluateReworkDecision({
      round: 2,
      baseMaxRework: 3,
      hardCap: 6,
      kind: 'gate',
      note: 'fail',
      judgeNote: 'fail',
      failCounts: [2, 2],
      reviewFindingHistory: [],
      history: ['round 0', 'round 1'],
      recordHistory: false,
      priorJudgedEffectiveMax: null,
      previousVerdict: null,
      priorConsecutiveUnresolvedBudget: eval1.result.consecutiveUnresolvedBudget,
      shadowStop: true,
      gateBaselineOnly: false,
      unresolvedClassification: true,
    });
    expect(eval2.exit).toBe('needs-human');
    expect(eval2.outcome).toBe('unconvergeable');
    expect(eval2.result.consecutiveUnresolvedBudget).toBe(2);
    expect(eval2.result.verdict).toBe('UNCONVERGEABLE');
  });

  test('budget exhaustion stops as needs-human and escalates tier on final gate round', async () => {
    const prior = emptyRunState();
    const out = await executeOrchestratorReworkDecideStage(
      {
        round: 2,
        baseMaxRework: 2,
        kind: 'gate',
        note: 'still failing',
        diagnose: async () => undefined,
      },
      dummyContext,
      prior,
    );
    expect(out.exit).toBe('needs-human');
    expect(out.outcome).toBe('budget-exhausted');
    expect(out.result.escalateTier).toBe('sol');
  });

  test('fails closed on invalid inputs and diagnose callback errors', async () => {
    const prior = emptyRunState();
    const badRound = await runReworkDecideStage({
      ask: { round: -1, baseMaxRework: 2 },
      context: dummyContext,
      prior,
    });
    expect(badRound.exit).toBe('failed');
    expect(badRound.outcome).toBe('invalid-rework-input');

    const threw = await runReworkDecideStage({
      ask: {
        round: 1,
        baseMaxRework: 2,
        diagnose: async () => {
          throw new Error('judge timeout');
        },
      },
      context: dummyContext,
      prior,
    });
    expect(threw.exit).toBe('failed');
    expect(threw.outcome).toBe('diagnose-error');
    expect(threw.result.reason).toContain('judge timeout');
    const next = applyPatch(prior, threw.patch);
    expect(next.rework.kind).toBe('gate');
  });
});
