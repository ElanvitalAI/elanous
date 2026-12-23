import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeScope, openScope } from '../rtcu/run-scope.js';
import { runBrowserAction as runAction } from './browser-contract-runtimes.js';
import { StepLedger } from '../browser-world/receipts.js';
import { parseWorldPolicy } from '../browser-world/policy.js';

type Reply = { ok?: boolean; code?: string; output?: string };
const runBrowserAction = async (...args: Parameters<typeof runAction>) => (await runAction(...args)) as Reply;

test('scoped actions admit the approved origin and refuse other origins and redirects', async () => {
  const runId = 'scope-boundary';
  const root = mkdtempSync(join(tmpdir(), 'browser-scope-'));
  let calls = 0;
  let answer: Record<string, unknown> = { ok: true, url: 'https://shop.invalid/path' };
  const contract = { act: async () => { calls++; return answer; } } as Parameters<typeof runBrowserAction>[0];
  const args = { runId, actorId: 'actor' };
  openScope({ runId, sites: ['https://shop.invalid'], windows: [], files: [], expiresAt: Date.now() + 60_000 });
  try {
    const act = async (url: string) => (await runBrowserAction(contract, { action: 'open' }, { ...args, url }, undefined, () => root)) as Record<string, unknown>;
    expect((await act('https://shop.invalid/start')).ok).toBe(true);
    expect((await act('https://other.invalid/')).code).toBe('outside-approval');
    expect(((await runBrowserAction(contract, { action: 'fill-form', values: {} }, { ...args, url: 'https://other.invalid/form' }, undefined, () => root)) as Record<string, unknown>).code).toBe('outside-approval');
    expect(calls).toBe(1);
    answer = { ok: true, url: 'https://other.invalid/', output: 'secret' };
    const redirected = await act('https://shop.invalid/redirect');
    expect(redirected.code).toBe('outside-approval');
    expect(JSON.stringify(redirected)).not.toContain('secret');
    const ledger = new StepLedger(root, parseWorldPolicy());
    ledger.record({ run: runId, actorId: 'actor', surface: 'desktop', kind: 'read', action: 'open', url: 'https://shop.invalid/page', title: '', input: '', status: 'ok', result: '', ms: 0 });
    answer = { ok: true, url: 'https://shop.invalid/page' };
    expect(((await runBrowserAction(contract, { action: 'click' }, args, undefined, () => root)) as Record<string, unknown>).ok).toBe(true);
    ledger.record({ run: runId, actorId: 'actor', surface: 'desktop', kind: 'read', action: 'open', url: 'https://other.invalid/', title: '', input: '', status: 'ok', result: '', ms: 0 });
    const before = calls;
    expect(((await runBrowserAction(contract, { action: 'click' }, args, undefined, () => root)) as Record<string, unknown>).code).toBe('outside-approval');
    expect(calls).toBe(before);
  } finally { closeScope(runId); }
});
