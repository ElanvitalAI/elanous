import { afterEach, expect, test } from 'bun:test';
import { getProviderForConfig, getProviderForConfigAsync } from './llm';

const originalFetch = globalThis.fetch;
const originalKey = process.env.ANTHROPIC_API_KEY;
const originalMode = process.env.ELANOUS_LLM_MODE;
afterEach(() => {
  if (originalMode === undefined) delete process.env.ELANOUS_LLM_MODE;
  else process.env.ELANOUS_LLM_MODE = originalMode;
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = originalKey;
});

async function captureKey(provider: ReturnType<typeof getProviderForConfig>): Promise<string | null> {
  let captured: string | null = null;
  globalThis.fetch = (async (_input, init) => {
    captured = new Headers(init?.headers).get('x-api-key');
    return new Response('data: {"type":"message_stop"}\n\n', { status: 200 });
  }) as typeof fetch;
  for await (const _ of provider.chat([{ role: 'user', content: 'hello' }])) { /* consume */ }
  return captured;
}

test('configured anthropic uses the installed key route', async () => {
  process.env.ELANOUS_LLM_MODE = 'real'; // Test the real router; fetch is intercepted below.
  process.env.ANTHROPIC_API_KEY = 'test-anthropic-env-key';
  const provider = getProviderForConfig({ llm: { provider: 'anthropic', model: 'claude-test' } } as Parameters<typeof getProviderForConfig>[0]);
  expect(await captureKey(provider)).toBe('test-anthropic-env-key');
});

test('explicit anthropic key takes precedence over installed key', async () => {
  process.env.ELANOUS_LLM_MODE = 'real'; // Test the real router; fetch is intercepted below.
  process.env.ANTHROPIC_API_KEY = 'test-anthropic-env-key';
  const provider = await getProviderForConfigAsync({ llm: { provider: 'anthropic', model: 'claude-test', apiKey: 'test-explicit-key' } } as Parameters<typeof getProviderForConfigAsync>[0]);
  expect(await captureKey(provider)).toBe('test-explicit-key');
});
