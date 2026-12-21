import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('M5-ELAN-IMPLEMENT-SUPERVISE-TICK SimKit scene reports green', async () => {
  const result = await runSimKit({
    ref: 'elan-organ/M5-ELAN-IMPLEMENT-SUPERVISE-TICK',
    seeds: [1, 2],
    isolate: 'inline',
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.scenes).toEqual(['M5-ELAN-IMPLEMENT-SUPERVISE-TICK']);
  expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
}, 30_000);
