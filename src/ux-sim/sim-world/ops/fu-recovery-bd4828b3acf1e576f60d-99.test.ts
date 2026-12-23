import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('FU-RECOVERY-BD4828B3ACF1E576F60D-99: fleet-impl stage slots include running work so free hosts place above target', async () => {
  const result = await runSimKit({
    ref: 'ops/FU-RECOVERY-BD4828B3ACF1E576F60D-99',
    seeds: [1],
    engine: 'both',
    isolate: 'inline',
  });
  expect(result.receipt.verdict, result.receipt.why.join(', ')).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
