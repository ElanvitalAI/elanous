import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('HEAL-GAP-LOOP real sweep scene', async () => {
  const result = await runSimKit({ ref: 'supervisors/GOAL-HEAL-GAP-LOOP-PROOF', seeds: [1], engine: 'both', isolate: 'inline' });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
