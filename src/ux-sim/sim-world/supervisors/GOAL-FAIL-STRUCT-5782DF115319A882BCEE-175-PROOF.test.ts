import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('verified lease removes worker native Codex hand copy and stops WATCH repeat', async () => {
  const result = await runSimKit({
    ref: 'supervisors/GOAL-FAIL-STRUCT-5782DF115319A882BCEE-175-PROOF',
    seeds: [1],
    engine: 'both',
    isolate: 'inline',
  });
  expect(result.receipt.totals.runs).toBe(1);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
