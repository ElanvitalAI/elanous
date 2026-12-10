import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('ops/BUILD-SIM-DEVICE passes across both engines for BRD-SUPPLY-PULL-HONEST-KPI', async () => {
  const res = await runSimKit({ ref: 'ops/BUILD-SIM-DEVICE', seeds: [1, 2, 3], engine: 'both', isolate: 'inline' });
  expect(res.receipt.verdict).toBe('green');
  expect(res.receipt.totals.pass).toBe(res.receipt.totals.runs);
}, 120_000);
