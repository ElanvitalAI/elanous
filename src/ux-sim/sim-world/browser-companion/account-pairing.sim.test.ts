import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('account-pairing done-when scene reports green', async () => {
  const result = await runSimKit({
    ref: 'browser-companion/ELANOUS-BROWSER-EXT-ACCOUNT-6',
    seeds: [1], isolate: 'inline', publish: () => null, sourceHead: null,
  });
  expect(result.receipt.scenes).toEqual(['ELANOUS-BROWSER-EXT-ACCOUNT-6']);
  expect(result.receipt.verdict).toBe('green');
}, 30_000);
