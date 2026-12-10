import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('BASELINE-FAILING-FOCUSED-ROOT-1 SimKit scene reports green', async () => {
  const result = await runSimKit({
    ref: 'ops/BASELINE-FAILING-FOCUSED-ROOT-1',
    seeds: [1],
    isolate: 'inline',
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.scenes).toEqual(['BASELINE-FAILING-FOCUSED-ROOT-1']);
  expect(result.receipt.verdict).toBe('green');
}, 30_000);
