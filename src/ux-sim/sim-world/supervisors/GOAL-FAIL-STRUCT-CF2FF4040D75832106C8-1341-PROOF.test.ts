import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('repeated transport timeouts keep one owned failure per worker', async () => {
  const result = await runSimKit({ ref: 'supervisors/GOAL-FAIL-STRUCT-CF2FF4040D75832106C8-1341-PROOF',
    seeds: [1], engine: 'both', isolate: 'inline' });
  expect(result.receipt.verdict, result.receipt.why.join(', ')).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
