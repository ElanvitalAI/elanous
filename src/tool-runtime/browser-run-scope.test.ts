import { expect, test } from 'bun:test';
import { closeScope, openScope } from '../rtcu/run-scope.js';
import { runBrowserAction as runAction } from './browser-contract-runtimes.js';

type Reply = { ok?: boolean; code?: string; output?: string };
const runBrowserAction = async (...args: Parameters<typeof runAction>) => (await runAction(...args)) as Reply;

test('a scoped browser action with no trusted page identity never reaches the driver', async () => {
  const runId = 'scope-run';
  let calls = 0;
  const contract = { act: async () => { calls++; return { ok: true }; } } as Parameters<typeof runBrowserAction>[0];
  openScope({ runId, sites: [], windows: [], files: [], expiresAt: Date.now() + 60_000 });
  try {
    const result = await runBrowserAction(contract, { action: 'click' }, { runId, actorId: 'actor' }) as Record<string, unknown>;
    expect(result.ok).toBe(false);
    expect(result.code).toBe('outside-approval');
    expect(calls).toBe(0);
  } finally { closeScope(runId); }
  await runBrowserAction(contract, { action: 'click' }, { runId, actorId: 'actor' });
  expect(calls).toBe(1);
});
