import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('pipeline stage-slots reports eight queue medians and both live resizes', async () => {
  const { receipt } = await runSimKit({
    ref: 'ops/HETERO-M4-STAGE-P50-TABLE',
    seeds: [1],
    isolate: 'inline',
    publish: () => null,
    sourceHead: null,
  });
  expect(receipt.scenes).toEqual(['HETERO-M4-STAGE-P50-TABLE']);
  expect(receipt.verdict).toBe('green');
}, 30_000);
