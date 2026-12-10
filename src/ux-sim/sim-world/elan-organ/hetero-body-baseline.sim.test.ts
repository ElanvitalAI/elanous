import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('HETERO-BODY-BASELINE SimKit scene reports green', async () => {
  const result = await runSimKit({
    ref: 'elan-organ/HETERO-BODY-BASELINE',
    seeds: [1],
    isolate: 'inline',
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.scenes).toEqual(['HETERO-BODY-BASELINE']);
  expect(result.receipt.verdict).toBe('green');
}, 30_000);
