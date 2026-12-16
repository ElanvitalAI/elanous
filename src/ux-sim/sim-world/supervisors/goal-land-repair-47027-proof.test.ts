import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('review waiting and stuck counts and same-head receipt admission pass on both engines', async () => {
  const { receipt } = await runSimKit({
    ref: 'supervisors/GOAL-LAND-REPAIR-47027-PROOF',
    seeds: [1, 2], engine: 'both', isolate: 'inline',
  });
  expect(receipt.verdict, receipt.why.join(", ")).toBe('green');
  expect(receipt.totals.pass).toBe(2);
}, 120_000);
