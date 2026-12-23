import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('the hq-drill-20261220 frozen outage keeps one owned failure across repeated observations', async () => {
  const result = await runSimKit({ ref: 'supervisors/GOAL-FAIL-STRUCT-024C589AEDDD1DF9975F-1344-PROOF',
    seeds: [1], engine: 'both', isolate: 'inline' });
  expect(result.receipt.verdict, result.receipt.why.join(', ')).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
