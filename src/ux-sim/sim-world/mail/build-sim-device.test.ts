import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('mail/MAIL-BUILD-SIM-DEVICE runs both engines in isolation', async () => {
  const result = await runSimKit({ ref: 'mail/MAIL-BUILD-SIM-DEVICE', seeds: [1, 2, 3, 4, 5], engine: 'both', isolate: 'inline' });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.pass).toBe(5);
}, 120_000);

test('mail/COREFIX-49427 runs judge order paths in both engines', async () => {
  const result = await runSimKit({ ref: 'mail/COREFIX-49427', seeds: [1, 2, 3, 4, 5], engine: 'both', isolate: 'inline' });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.pass).toBe(5);
}, 120_000);
