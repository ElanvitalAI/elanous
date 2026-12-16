import { expect, test } from 'bun:test';
import { fakeEnv } from '../../simkit/fake-env.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { runSimKit } from '../../simkit/run.js';

test('fakeEnv never consults the parent environment', () => {
  const parent = process.env;
  let fixture: NodeJS.ProcessEnv;
  try {
    const deny = (): never => { throw new Error('read parent environment'); };
    process.env = new Proxy(parent, { get: deny, ownKeys: deny, has: deny });
    fixture = fakeEnv({ NODE_ENV: undefined });
  } finally {
    process.env = parent;
  }
  expect(fixture).toEqual({ NODE_ENV: 'test' });
});

test('supervisors/GOAL-SIM-FAKE-ENV-HELPER-PROOF', async () => {
  const { receipt } = await runSimKit({ ref: 'supervisors/GOAL-SIM-FAKE-ENV-HELPER-PROOF', isolate: 'inline' });
  expect(receipt.verdict).toBe('green');
  expect(receipt.totals.pass).toBe(receipt.totals.runs);
}, loadSimKitPolicy().run.wallBudgetMs);
