import { expect, test } from 'bun:test';
import { reviewWaitsFromLedger } from '../../../kit/review-loop/index.js';

test('a no-receipt land decision remains invisible to the review wait reader', () => {
  const rows = [{ event: 'decision', cls: 'no-receipt', pr: 42, head: 'head-a', at: '2026-12-10T00:00:00.000Z' }];
  expect(reviewWaitsFromLedger(rows)).toEqual([]);
});
