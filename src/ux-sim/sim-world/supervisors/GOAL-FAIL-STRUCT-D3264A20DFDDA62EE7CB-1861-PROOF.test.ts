import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('B-PREGATE gap remeasurement stays one incident', async () => {
  const result = await runSimKit({ ref: 'supervisors/GOAL-FAIL-STRUCT-D3264A20DFDDA62EE7CB-1861-PROOF', seeds: [1], engine: 'both', isolate: 'inline' });
  expect(result.receipt.totals.runs).toBe(1);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
