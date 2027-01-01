import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('HEAL restores granted B-SHARD data_disk capability on fixed hosts and prevents recurrence', async () => {
  const result = await runSimKit({
    ref: 'ops/FAIL-STRUCT-4043B97E2B86C4649DFD-814',
    seeds: [1],
    engine: 'both',
    isolate: 'inline',
  });
  expect(result.receipt.verdict, result.receipt.why.join(', ')).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
