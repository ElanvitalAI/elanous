import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('SUPPLY roster-depth and idle-placement constraints hold without false supply-refill breaches', async () => {
  const result = await runSimKit({
    ref: 'ops/FAIL-STRUCT-AE9003F6EB741A1D8CA3-94',
    seeds: [1],
    engine: 'both',
    isolate: 'inline',
  });
  expect(result.receipt.verdict, result.receipt.why.join(', ')).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
