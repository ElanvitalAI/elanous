import policyPack from '../../graphs/policies/harness-budget-gate.yaml';
import { isRecord } from '../primitives/guards.js';

export interface BudgetGatePolicyPack {
  readonly version: 1;
  readonly minHeadroomPercent: number;
}

export function isBudgetGatePercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function validateBudgetGatePolicy(value: unknown): BudgetGatePolicyPack {
  if (!isRecord(value) || value.version !== 1 || !isBudgetGatePercent(value.minHeadroomPercent)) {
    throw new Error('harness-budget-gate.yaml requires version 1 and minHeadroomPercent between 0 and 100');
  }
  return { version: value.version, minHeadroomPercent: value.minHeadroomPercent };
}

export const budgetGatePolicy = validateBudgetGatePolicy(policyPack);
