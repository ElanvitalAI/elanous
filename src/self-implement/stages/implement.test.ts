import { describe, expect, test } from 'bun:test';
import type { ChildLlmSelection } from '../../agent/run-context.js';
import { executeOrchestratorImplementStage } from '../orchestrator.js';
import { applyPatch, type RunState, type StageContext } from './context.js';
import { evaluateImplementOutcome, runImplementStage } from './implement.js';

function emptyRunState(): RunState {
  return {
    impl: {
      round: 0,
      ok: null,
      summary: null,
      toolCalls: null,
      goalOnlyReworkUsed: false,
      childLlm: null,
      childLlmReselections: [],
    },
    gate: {
      passed: null,
      deferredToLand: false,
      testStepExecuted: null,
      unverified: [],
      measuredFileCount: null,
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
  identity: { runId: 'run-implement-1', source: 'explicit' as const },
} as unknown as StageContext;

const grokChild: ChildLlmSelection = { provider: 'grok', model: 'grok-4', source: 'config' };
const codexChild: ChildLlmSelection = { provider: 'openai-codex', model: 'gpt-6-terra', source: 'config', effort: 'high' };

describe('SI-STAGE-IMPLEMENT (W3 3a)', () => {
  test('successful implement returns exit=done, outcome=continue, and valid RunState.impl StatePatch', async () => {
    const prior = emptyRunState();
    const out = await runImplementStage({
      ask: {
        worktreePath: '/tmp/wt-impl-1',
        goal: 'implement feature X',
        round: 0,
        childLlm: codexChild,
        requireChanges: true,
        runImplement: async () => ({
          ok: true,
          summary: 'implemented feature X with tests',
          toolCalls: 7,
          changedFiles: ['src/x.ts', 'src/x.test.ts'],
        }),
      },
      context: dummyContext,
      prior,
    });

    expect(out.exit).toBe('done');
    expect(out.outcome).toBe('continue');
    expect(out.result.ok).toBe(true);
    expect(out.result.toolCalls).toBe(7);
    expect(out.result.changedFiles).toEqual(['src/x.ts', 'src/x.test.ts']);

    const next = applyPatch(prior, out.patch);
    expect(next.impl.round).toBe(0);
    expect(next.impl.ok).toBe(true);
    expect(next.impl.toolCalls).toBe(7);
    expect(next.impl.childLlm).toEqual(codexChild);
  });

  test('reselects child provider on rework round when grok quota is exhausted and records reselection in StatePatch', async () => {
    const prior = emptyRunState();
    prior.impl.childLlm = grokChild;
    const observedChildren: Array<ChildLlmSelection | null> = [];

    const out = await executeOrchestratorImplementStage(
      {
        worktreePath: '/tmp/wt-impl-2',
        goal: 'fix failing gate',
        round: 1,
        reworkNote: 'fix unit test failure',
        goalOnlyRework: true,
        reworkProviderCheck: {
          grokQuota: 'exhausted',
          grokCredential: 'available',
          alternate: codexChild,
          alternateCredential: 'available',
        },
        runImplement: async (req) => {
          observedChildren.push(req.childLlm);
          return {
            ok: true,
            summary: 'reworked with codex',
            toolCalls: 4,
            changedFiles: ['src/x.ts'],
          };
        },
      },
      dummyContext,
      prior,
    );

    expect(out.exit).toBe('done');
    expect(out.outcome).toBe('continue');
    expect(observedChildren).toEqual([codexChild]);
    expect(out.result.childLlmReselected).toBe(true);
    expect(out.result.goalOnlyReworkUsed).toBe(true);
    expect(out.result.childLlmReselections).toHaveLength(1);
    expect(out.result.childLlmReselections[0]).toMatchObject({
      round: 1,
      previous: grokChild,
      selected: codexChild,
      reason: 'grok-quota-exhausted',
    });

    const next = applyPatch(prior, out.patch);
    expect(next.impl.childLlm).toEqual(codexChild);
    expect(next.impl.goalOnlyReworkUsed).toBe(true);
    expect(next.impl.childLlmReselections).toHaveLength(1);
  });

  test('classifies no-changes, credential failure, parked, timed-out, and rework cleanly', () => {
    expect(evaluateImplementOutcome({ ok: true, summary: 'empty', changedFiles: [] }, { requireChanges: true }))
      .toMatchObject({ exit: 'needs-human', outcome: 'no-changes' });
    expect(evaluateImplementOutcome({ ok: false, summary: '401', credentialFailure: true }))
      .toMatchObject({ exit: 'needs-human', outcome: 'credential-failure' });
    expect(evaluateImplementOutcome({ ok: false, summary: 'waiting', termination: 'parked' }))
      .toMatchObject({ exit: 'needs-human', outcome: 'parked' });
    expect(evaluateImplementOutcome({ ok: false, summary: 'deadline', termination: 'timed-out' }))
      .toMatchObject({ exit: 'failed', outcome: 'timed-out' });
    expect(evaluateImplementOutcome({ ok: false, summary: 'partial edit' }))
      .toMatchObject({ exit: 'rework', outcome: 'rework' });
  });

  test('fails closed on missing worktreePath, missing goal, invalid round, and callback throw', async () => {
    const prior = emptyRunState();
    const noWt = await runImplementStage({
      ask: { worktreePath: '  ', goal: 'g' },
      context: dummyContext,
      prior,
    });
    expect(noWt.exit).toBe('failed');
    expect(noWt.outcome).toBe('invalid-worktree');

    const noGoal = await runImplementStage({
      ask: { worktreePath: '/tmp/wt', goal: '' },
      context: dummyContext,
      prior,
    });
    expect(noGoal.exit).toBe('failed');
    expect(noGoal.outcome).toBe('invalid-goal');

    const badRound = await runImplementStage({
      ask: { worktreePath: '/tmp/wt', goal: 'g', round: -1 },
      context: dummyContext,
      prior,
    });
    expect(badRound.exit).toBe('failed');
    expect(badRound.outcome).toBe('invalid-round');

    const threw = await runImplementStage({
      ask: {
        worktreePath: '/tmp/wt',
        goal: 'g',
        runImplement: async () => {
          throw new Error('child crashed');
        },
      },
      context: dummyContext,
      prior,
    });
    expect(threw.exit).toBe('failed');
    expect(threw.outcome).toBe('implement-error');
    expect(threw.result.providerError).toBe('child crashed');
    const next = applyPatch(prior, threw.patch);
    expect(next.impl.ok).toBe(false);
  });
});
