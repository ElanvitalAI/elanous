// GROK-NATIVE-PRIMARY (CEO 12-03 19:3x) — the native grok provider is the subscription and nothing else:
// no login → visible failure; 401 after a failed refresh → visible failure, never the XAI_API_KEY (paid);
// a failed grok turn moves only along uses.yaml subscription_fallback, never to a paid API.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrokProvider, GrokSubscriptionAuthError, _remainingFallbackProviderNamesForTest } from '../src/llm';

const tmpRoot = tmpdir();

const KEYS = ['HOME', 'ELANOUS_TEST_USER_HOME', 'ELANOUS_TEST_USER_HOME_PID', 'PATH', 'XAI_API_KEY', 'GROK_API_KEY', 'GROK_CODE_XAI_API_KEY', 'ELANOUS_LLM_MODE'] as const;
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let home = '';
let urls: string[] = [];
let status = 401;

function writeSubscription(): void {
  mkdirSync(join(home, '.grok'), { recursive: true });
  writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({
    'https://auth.x.ai::test-client': { key: 'sub-access', refresh_token: 'r', user_id: 'u1', expires_at: new Date(Date.now() + 5 * 3600_000).toISOString() },
  }));
}

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  home = mkdtempSync(join(tmpRoot, 'grok-native-primary-'));
  process.env.HOME = home;
  // The test-universe user home (src/instance/resolve.ts userHomeDir) — where the grok auth file is read.
  process.env.ELANOUS_TEST_USER_HOME = home;
  process.env.ELANOUS_TEST_USER_HOME_PID = String(process.pid);
  // No grok CLI on PATH: the refresh attempt cannot renew, so the 401 path is exercised.
  process.env.PATH = '/usr/bin:/bin';
  process.env.XAI_API_KEY = 'paid-key-must-not-be-used';
  urls = [];
  status = 401;
  globalThis.fetch = (async (url: string | URL | Request) => {
    urls.push(String(url));
    if (status !== 200) return new Response(JSON.stringify({ error: 'unauthorized' }), { status, headers: { 'content-type': 'application/json' } });
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});

async function drain(): Promise<void> {
  for await (const _ of GrokProvider.streamChat!([{ role: 'user', content: 'x' }], { model: 'grok-4.7' })) { /* drain */ }
}

test('no subscription login + an API key → not available, visible failure, no request at all', async () => {
  expect(GrokProvider.available()).toBe(false);
  await expect(drain()).rejects.toBeInstanceOf(GrokSubscriptionAuthError);
  expect(urls).toEqual([]);
});

test('subscription 401 and no renewal → visible failure; the API key endpoint is never called', async () => {
  writeSubscription();
  expect(GrokProvider.available()).toBe(true);
  const err = await drain().then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(GrokSubscriptionAuthError);
  expect(String((err as Error).message)).toContain('grok login');
  // Only the subscription proxy was called (its own transport retry may repeat it); the paid endpoint never.
  expect([...new Set(urls)]).toEqual(['https://cli-chat-proxy.grok.com/v1/chat/completions']);
});

test('a subscription that answers is used as before', async () => {
  writeSubscription();
  status = 200;
  await drain();
  expect(urls).toEqual(['https://cli-chat-proxy.grok.com/v1/chat/completions']);
});

test('a failed grok turn moves only to subscription steps — never a paid API provider', () => {
  const names = _remainingFallbackProviderNamesForTest(['grok']);
  for (const n of names) expect(['openai-codex', 'acp:claude', 'acp:agy']).toContain(n);
});
