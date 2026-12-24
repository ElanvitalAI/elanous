import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('FAIL-STRUCT-C2ED21EB82C4A86E7E65-1343 prevents repeated Host transport failure incidents', async () => {
  const result = await runSimKit({
    ref: 'ops/FAIL-STRUCT-C2ED21EB82C4A86E7E65-1343',
    seeds: [1],
    engine: 'both',
    isolate: 'inline',
  });
  expect(result.receipt.verdict, result.receipt.why.join(', ')).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
