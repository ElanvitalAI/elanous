import { expect, test } from 'bun:test';
import { loadPodBudgetGatePolicy } from './pod-budget-gate-policy.js';

// OP #93793 set the weekly planning ceiling.
test('the bundled policy preserves the 80% weekly Codex planning ceiling', () => {
  expect(loadPodBudgetGatePolicy().planningCodexWeeklyMaxUsedPercent).toBe(80);
});

test('the loader rejects malformed policy packs with a field-specific error', () => {
  for (const pack of [null, [], {}, ...['80', -1, 101, NaN, Infinity].map(
    (ceiling) => ({ planning_codex_weekly_ceiling_percent: ceiling }),
  )]) {
    expect(() => loadPodBudgetGatePolicy(pack)).toThrow(
      'Invalid pod budget gate policy pack. planning_codex_weekly_ceiling_percent must be a number from 0 to 100.',
    );
  }
});

test('the loader returns the supplied threshold', () => {
  expect(loadPodBudgetGatePolicy({ planning_codex_weekly_ceiling_percent: 75.5 }))
    .toEqual({ planningCodexWeeklyMaxUsedPercent: 75.5 });
});
