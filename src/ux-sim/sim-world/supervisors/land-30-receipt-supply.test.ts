import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('supervisors/GOAL-LAND-30-RECEIPT-SUPPLY-PROOF passes across both engines', async () => {
  const res = await runSimKit({
    ref: 'supervisors/GOAL-LAND-30-RECEIPT-SUPPLY-PROOF',
    seeds: [1, 2],
    engine: 'both',
    isolate: 'inline',
  });
  expect(res.receipt.verdict).toBe('green');
  expect(res.receipt.totals.pass).toBe(res.receipt.totals.runs);
}, 120_000);
