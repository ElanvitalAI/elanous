import { expect, test } from 'bun:test';
import { parseHarnessBudgetGate } from '../user-config.js';
import { budgetGatePolicy, type BudgetGatePolicyPack } from './budget-gate-policy.js';

test('CFG-DEFAULT-HARNESS-GATES-3 ships a version 1 budget-gate default', () => {
  // Source: 내부 문서 `RFC-one-loop-engine-senses-posture-and-resolution-2026-09-26` (15% headroom).
  const expected: BudgetGatePolicyPack = { version: 1, minHeadroomPercent: 15 };

  expect(budgetGatePolicy).toEqual(expected);
  expect(parseHarnessBudgetGate(undefined).minHeadroomPercent).toBe(expected.minHeadroomPercent);
});
