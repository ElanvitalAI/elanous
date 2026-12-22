import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-IMMUNE-LAUNCH-WITHOUT-RECEIPT-ANTIGEN-PROOF.js';
import { guardSupplyLaunch, issueSupplyReceipt, loadSupplyContracts, requisitionFromGoalContract } from '../../../kit/supply-requisition/index.js';

test('live fleet door refuses unreceipted supply and issues one replacement', async () => {
  for (const seed of [1, 2]) {
    expect(await simWorldScenarios[0]!.run({ seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  }
});

test('receipt guard rejects absent, empty and mismatched receipts', () => {
  const contracts = loadSupplyContracts();
  const issued = issueSupplyReceipt(requisitionFromGoalContract({ goalId: 'receipt-proof' }, contracts), contracts);
  expect(issued.status).toBe('issued');
  if (issued.status !== 'issued') throw new Error(issued.reason);
  const input = { door: 'fleet-batch', requisitionId: issued.receipt.requisitionId };
  expect(guardSupplyLaunch(input).ok).toBe(false);
  expect(guardSupplyLaunch({ ...input, receipt: { ...issued.receipt, receiptId: ' ' } }).ok).toBe(false);
  expect(guardSupplyLaunch({ ...input, receipt: { ...issued.receipt, requisitionId: 'other' } }).ok).toBe(false);
  expect(guardSupplyLaunch({ ...input, receipt: issued.receipt }).ok).toBe(true);
});
