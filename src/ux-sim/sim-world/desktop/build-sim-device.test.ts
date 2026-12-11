import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('desktop vault key scene passes on both engines', async () => {
  const res = await runSimKit({ ref: 'desktop/BUILD-SIM-DEVICE', seeds: [1, 2, 3], engine: 'both', isolate: 'inline' });
  expect(res.receipt.verdict).toBe('green');
  expect(res.receipt.totals.pass).toBe(res.receipt.totals.runs);
}, 120_000);
