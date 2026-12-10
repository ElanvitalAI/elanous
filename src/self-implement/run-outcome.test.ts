import { describe, expect, test } from 'bun:test';
import {
  REWORK_BUDGET_VERDICTS,
  resolveLiveDoneWhenOutcome,
  resolveRunOutcome,
  verifyLiveDoneWhenReceipt,
  type LiveDoneWhenReceipt,
  type ReworkBudgetVerdict,
} from './run-outcome.js';

const HEAD_40 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const HEAD_12 = 'a1b2c3d4e5f6';
const OTHER_40 = 'ffffffffffffffffffffffffffffffffffffffff';

const validLiveReceipt = (): LiveDoneWhenReceipt => ({
  hostKind: 'real-host',
  host: 'fixture-exec-host-1',
  hints: 0,
  prHead: HEAD_40,
  expectedPrHead: HEAD_40,
  doneWhenPassed: true,
});

describe('resolveRunOutcome', () => {
  test('successful output is completed without supervisor continuation state', () => {
    expect(resolveRunOutcome({ termination: 'completed' })).toEqual({ outcome: 'completed' });
  });

  test('an applied UNCONVERGEABLE verdict with confirmed merge evidence is merged', () => {
    expect(resolveRunOutcome({ termination: 'supervisor-abandoned', verdict: 'UNCONVERGEABLE', applied: true, merged: true }))
      .toEqual({ outcome: 'merged' });
  });

  test('an applied UNCONVERGEABLE verdict without merge evidence remains abandoned', () => {
    expect(resolveRunOutcome({ termination: 'supervisor-abandoned', verdict: 'UNCONVERGEABLE', applied: true }))
      .toEqual({ outcome: 'abandoned' });
  });

  test('a hard-cap termination is budget-exhausted and preserves an EXTEND disagreement', () => {
    expect(resolveRunOutcome({ termination: 'budget-exhausted', lastVerdict: 'EXTEND' }))
      .toEqual({ outcome: 'budget-exhausted', supervisorWantedContinue: true });
  });

  test('a missing current-round verdict does not manufacture supervisorWantedContinue after an earlier EXTEND', () => {
    const outcome = resolveRunOutcome({ termination: 'budget-exhausted' });
    expect(outcome).toEqual({ outcome: 'budget-exhausted' });
    expect(outcome).not.toHaveProperty('supervisorWantedContinue');
  });

  test('a non-EXTEND final verdict does not manufacture supervisorWantedContinue', () => {
    const outcome = resolveRunOutcome({ termination: 'budget-exhausted', lastVerdict: 'UNCONVERGEABLE' });
    expect(outcome).toEqual({ outcome: 'budget-exhausted' });
    expect(outcome).not.toHaveProperty('supervisorWantedContinue');
  });

  test('other normal terminal failures remain structurally abandoned', () => {
    expect(resolveRunOutcome({ termination: 'abandoned' })).toEqual({ outcome: 'abandoned' });
  });
});

describe('live done-when receipt enforcement (LIVE-OUTCOME-DONE-WHEN-1)', () => {
  test('accepts real-host, zero-hint, matching PR-head and done-when-pass receipts', () => {
    const verification = verifyLiveDoneWhenReceipt(validLiveReceipt());
    expect(verification).toEqual({
      ok: true,
      host: 'fixture-exec-host-1',
      prHead: HEAD_40,
      hints: 0,
    });
    expect(resolveLiveDoneWhenOutcome(validLiveReceipt())).toEqual({
      outcome: 'completed',
      verifiedLiveDoneWhen: true,
    });
    expect(resolveRunOutcome({
      termination: 'completed',
      requireLiveDoneWhen: true,
      liveDoneWhenReceipt: { ...validLiveReceipt(), prHead: HEAD_12 },
    })).toEqual({
      outcome: 'completed',
      verifiedLiveDoneWhen: true,
    });
  });

  test('rejects a simulation-only receipt even when hints are zero, head matches, and done-when passes', () => {
    const simReceipt: LiveDoneWhenReceipt = {
      ...validLiveReceipt(),
      hostKind: 'simulation',
      simulationOnly: true,
    };
    expect(verifyLiveDoneWhenReceipt(simReceipt)).toEqual({
      ok: false,
      reasons: ['simulation-only-receipt'],
    });
    expect(resolveLiveDoneWhenOutcome(simReceipt)).toEqual({
      outcome: 'abandoned',
      rejectionReasons: ['simulation-only-receipt'],
    });

    expect(resolveLiveDoneWhenOutcome({ ...validLiveReceipt(), hostKind: 'synthetic' })).toEqual({
      outcome: 'abandoned',
      rejectionReasons: ['simulation-only-receipt'],
    });
    expect(resolveLiveDoneWhenOutcome({ ...validLiveReceipt(), simulationOnly: true })).toEqual({
      outcome: 'abandoned',
      rejectionReasons: ['simulation-only-receipt'],
    });
  });

  test('rejects missing receipt, non-zero hints, PR head mismatch, missing host, and failed done-when', () => {
    expect(resolveLiveDoneWhenOutcome(undefined)).toEqual({
      outcome: 'abandoned',
      rejectionReasons: ['missing-live-receipt'],
    });
    expect(resolveLiveDoneWhenOutcome({ ...validLiveReceipt(), hints: 1 })).toEqual({
      outcome: 'abandoned',
      rejectionReasons: ['non-zero-hints'],
    });
    expect(resolveLiveDoneWhenOutcome({ ...validLiveReceipt(), prHead: OTHER_40 })).toEqual({
      outcome: 'abandoned',
      rejectionReasons: ['pr-head-mismatch'],
    });
    expect(resolveLiveDoneWhenOutcome({ ...validLiveReceipt(), doneWhenPassed: false })).toEqual({
      outcome: 'abandoned',
      rejectionReasons: ['done-when-not-passed'],
    });
    expect(resolveLiveDoneWhenOutcome({
      hostKind: 'other-host',
      host: '   ',
      hints: 2,
      prHead: 'bad-sha',
      expectedPrHead: HEAD_40,
      doneWhenPassed: false,
    })).toEqual({
      outcome: 'abandoned',
      rejectionReasons: [
        'non-real-host',
        'missing-real-host',
        'non-zero-hints',
        'invalid-pr-head',
        'done-when-not-passed',
      ],
    });
  });
});

describe('REWORK_BUDGET_VERDICTS', () => {
  test('keeps the four current canonical literals and derives ReworkBudgetVerdict from them', () => {
    expect([...REWORK_BUDGET_VERDICTS]).toEqual([
      'EXTEND',
      'SUFFICIENT',
      'UNCONVERGEABLE',
      'CONTRACT-CONFLICT',
    ]);
    const derived: ReworkBudgetVerdict = REWORK_BUDGET_VERDICTS[0];
    expect(derived).toBe('EXTEND');
    expect(REWORK_BUDGET_VERDICTS).toHaveLength(4);
  });
});
