import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('single-volume HEAL incident lifecycle', async () => {
  const result = await runSimKit({ ref: 'supervisors/GOAL-FAIL-STRUCT-4B54396207C5F3197262-1136-PROOF', seeds: [1], engine: 'both', isolate: 'inline' });
  expect(result.receipt.totals.runs).toBe(1);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
