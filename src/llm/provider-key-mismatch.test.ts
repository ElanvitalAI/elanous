import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetKeyCacheForTests, keyFromCacheOrEnv } from '../config.js';
import { getProviderForConfig, PROVIDERS, type LLMProvider } from '../llm.js';
import { userHomeDir } from '../instance/resolve.js';
import type { UserConfig } from '../user-config/types.js';
import { foreignKeyIssuer, keyIssuer } from './key-issuer.js';
import { llmConfigFor } from './provider-credentials.js';

// Synthetic keys in each issuer's public format.
const OPENAI = 'sk-proj-synthetic', OPENROUTER = 'sk-or-synthetic', ANTHROPIC = 'sk-ant-synthetic';
const LABEL: Record<string, string> = { [OPENAI]: 'openai', [OPENROUTER]: 'openrouter', [ANTHROPIC]: 'anthropic' };
const ENV = ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ELANOUS_KEY_CACHE_DIR', 'ELANOUS_KEEP_ENV_KEYS', 'ELANOUS_LLM_MODE'] as const;
const realFetch = globalThis.fetch;
let saved: Array<string | undefined> = [];
let keyDir = '';
// Each case starts with an empty key cache. Under `bun test` config.ts reads keys from the empty test home, never this machine's.
beforeEach(() => {
  saved = ENV.map((name) => process.env[name]);
  for (const name of ENV) delete process.env[name];
  keyDir = mkdtempSync(join(tmpdir(), 'provider-key-mismatch-'));
  process.env.ELANOUS_KEY_CACHE_DIR = keyDir;
  _resetKeyCacheForTests();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  ENV.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  rmSync(keyDir, { recursive: true, force: true });
  _resetKeyCacheForTests();
});

async function sentTo(provider: LLMProvider): Promise<{ sent: Array<{ host: string; key: string }>; error: string }> {
  const sent: Array<{ host: string; key: string }> = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const key = (headers.get('authorization') ?? headers.get('x-api-key') ?? '').replace(/^Bearer /, '');
    sent.push({ host: new URL(String(url)).host, key: LABEL[key] ?? 'not-synthetic' });
    return new Response('{"error":{"message":"synthetic stop"}}', { status: 400 });
  }) as unknown as typeof fetch;
  try { for await (const _ of provider.streamChat!([{ role: 'user', content: 'ping' }])) { /* drain */ } return { sent, error: '' }; }
  catch (error) { return { sent, error: String(error) }; }
}
const config = (llm: Record<string, unknown>) => ({ llm } as unknown as UserConfig);

test('a key names its issuer only by public format, and custom keys name no one', () => {
  expect([OPENAI, OPENROUTER, ANTHROPIC, 'custom-gateway', undefined].map(keyIssuer)).toEqual(['openai', 'openrouter', 'anthropic', undefined, undefined]);
  expect(foreignKeyIssuer('openrouter', OPENAI)).toBe('openai');
  expect(foreignKeyIssuer('openrouter', OPENROUTER)).toBeUndefined();
  expect(foreignKeyIssuer('opengateway', OPENAI)).toBeUndefined();
});

test('switching the provider leaves the base key and base URL behind', () => {
  const base = { provider: 'openai-codex', model: 'm', apiKey: OPENAI, baseUrl: 'https://base.example' };
  expect(llmConfigFor(base, 'openrouter', 'z')).toMatchObject({ provider: 'openrouter', model: 'z', apiKey: undefined, baseUrl: undefined });
  expect(llmConfigFor(base, 'openai-codex', 'n')).toEqual({ ...base, model: 'n' });
  expect(llmConfigFor({ ...base, rotation: [{ provider: 'openrouter', apiKey: OPENROUTER }] }, 'openrouter').apiKey).toBe(OPENROUTER);
});

test('a caller that only rewrites the provider sends its own OpenRouter key, never the OpenAI key', async () => {
  process.env.OPENROUTER_API_KEY = OPENROUTER;
  const { sent } = await sentTo(getProviderForConfig(config({ provider: 'openrouter', model: 'openai/gpt-6-luna', apiKey: OPENAI }), 'openai/gpt-6-luna'));
  expect([...new Set(sent.map(call => `${call.host} ${call.key}`))]).toEqual(['openrouter.ai openrouter']);
});

test('a wrong key in the provider\'s own slot is refused before any request, and the refusal shows no key', async () => {
  process.env.OPENROUTER_API_KEY = OPENAI;
  const provider = getProviderForConfig(config({ provider: 'openrouter', model: 'openai/gpt-6-luna' }), 'openai/gpt-6-luna');
  expect(provider.available()).toBe(false);
  const { sent, error } = await sentTo(provider);
  expect(sent).toEqual([]);
  expect(error).toContain('refused before sending');
  expect(error.includes(OPENAI)).toBe(false);
});

test.each([['anthropic', 'claude-opus-5-5'], ['gemini', 'gemini-3-pro']])('%s never receives another issuer\'s key', async (name, model) => {
  const provider = getProviderForConfig(config({ provider: name, model, apiKey: OPENROUTER, baseUrl: 'https://unused.example' }), model);
  expect(provider.available()).toBe(false);
  expect((await sentTo(provider)).sent).toEqual([]);
});

test.each([['openai', 'OPENAI_API_KEY'], ['anthropic', 'ANTHROPIC_API_KEY'], ['gemini', 'GEMINI_API_KEY']])('%s picked by name refuses another issuer\'s key too', async (name, slot) => {
  process.env[slot] = OPENROUTER;
  expect(PROVIDERS[name]!.available()).toBe(false);
  const { sent, error } = await sentTo(PROVIDERS[name]!);
  expect(sent).toEqual([]);
  expect(error).toContain('refused before sending');
  expect(error.includes(OPENROUTER)).toBe(false);
});

test('a custom gateway keeps the key the user configured for it', async () => {
  const { sent } = await sentTo(getProviderForConfig(config({ provider: 'openai', model: 'gpt-6-luna', apiKey: ANTHROPIC, baseUrl: 'https://gateway.example/v1' }), 'gpt-6-luna'));
  expect(sent[0]).toEqual({ host: 'gateway.example', key: 'anthropic' });
});

test('under bun test the default key cache is the empty test home, not the user\'s', async () => {
  delete process.env.ELANOUS_KEY_CACHE_DIR;
  _resetKeyCacheForTests();
  expect(userHomeDir()).not.toBe(homedir());
  expect(keyFromCacheOrEnv('OPENROUTER_API_KEY') === undefined).toBe(true); // a boolean, so a failure prints no key
});
