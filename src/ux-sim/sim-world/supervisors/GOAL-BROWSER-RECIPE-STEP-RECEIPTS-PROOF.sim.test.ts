import { expect, test } from 'bun:test';
import { receiptCursorPoint } from '../../../browser-world/receipts.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { runSimKit } from '../../simkit/run.js';

test('cursor evidence strips labels and rejects non-finite coordinates', () => {
  expect(receiptCursorPoint({ cursorPoint: { x: 0, y: 0, label: 'private' } })).toEqual({ x: 0, y: 0 });
  expect(receiptCursorPoint({ cursorPoint: { x: Infinity, y: 1 } })).toBeUndefined();
  expect(receiptCursorPoint({ cursorPoint: { x: 1, y: NaN } })).toBeUndefined();
});

for (const scene of ['GOAL-BROWSER-RECIPE-STEP-RECEIPTS-PROOF', 'BROWSER-RECIPE-STEP-RECEIPTS-stale-target', 'BROWSER-RECIPE-STEP-RECEIPTS-empty-frame']) test(`supervisors/${scene}`, async () => {
  const { receipt } = await runSimKit({ ref: `supervisors/${scene}`, isolate: 'inline' });
  expect(receipt.verdict).toBe('green');
  expect(receipt.totals.pass).toBe(receipt.totals.runs);
}, loadSimKitPolicy().run.wallBudgetMs);
