import type { LLMToolSpec } from './llm/tool-spec.js';
import { expect, spyOn, test } from 'bun:test';
import { debug } from './debug/log.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUserConfig, saveUserConfig } from './user-config.js';
import { getProviderForConfig, sanitizeToolSchemaForKimi } from './llm.js';
import { withRealProviderFakeFetchDevice } from './ux-sim/fake-fetch.js';
import { isOpenRouterGrokModel, sanitizeToolSchemaForGrok } from './llm-tool-schema.js';
import type { UserConfig } from './user-config/types.js';

const schema = {
  type: 'object',
  properties: {
    a: { $ref: '#/x', description: 'd' },
    b: { type: 'array', items: [{ type: 'string' }, { type: 'number' }], minItems: 2, maxItems: 2 },
  },
};
const tools: LLMToolSpec[] = [{ name: 'demo', description: 'demo', parameters: schema }];
const messages = [{ role: 'user' as const, content: 'hello' }];

async function captureRequest(provider: string, model: string, preferences?: Record<string, unknown>, requestTools = tools) {
  const bodies: Record<string, any>[] = [];
  const urls: string[] = [];
  const url = provider === 'openrouter' ? 'https://openrouter.ai/api/v1/chat/completions'
    : provider === 'grok' ? 'https://fake-grok.invalid/v1/chat/completions'
      : provider === 'local' ? 'http://localhost:1234/v1/chat/completions'
        : 'https://api.openai.com/v1/chat/completions';
  const respond = (request: { url: string; body: string | null }) => {
    urls.push(request.url);
    bodies.push(JSON.parse(request.body ?? 'null'));
    return new Response('data: [DONE]\n\n', { status: 200 });
  };
  await withRealProviderFakeFetchDevice([
    { url, method: 'POST', response: respond },
  ], async () => {
    // Give Grok an explicit fake gateway so a host subscription cannot replace
    // this test's URL with cli-chat-proxy.grok.com during credential resolution.
    const baseUrl = provider === 'grok' ? 'https://fake-grok.invalid/v1'
      : provider === 'local' ? 'http://localhost:1234/v1' : undefined;
    const config = { llm: { provider, model, apiKey: 'test-key', ...(baseUrl ? { baseUrl } : {}), ...(preferences ? { openrouter: { providerPreferences: preferences } } : {}) } } as UserConfig;
    for await (const _ of getProviderForConfig(config).streamChat!(messages, { tools: requestTools })) { /* consume */ }
  });
  return { body: bodies[0]!, url: urls[0] };
}

test('OpenRouter provider defaults and shallow config override preserve usage.include', async () => {
  const base = (await captureRequest('openrouter', 'openrouter/z-ai/glm-5.3')).body;
  expect(base.provider).toEqual({ require_parameters: true, allow_fallbacks: true });
  expect(base.usage).toEqual({ include: true });
  const override = (await captureRequest('openrouter', 'openrouter/z-ai/glm-5.3', { order: ['z-ai'], allow_fallbacks: false })).body;
  expect(override.provider).toEqual({ require_parameters: true, allow_fallbacks: false, order: ['z-ai'] });
  expect(override.usage).toEqual({ include: true });
});

test('user config preserves object-shaped OpenRouter provider preferences', async () => {
  const root = mkdtempSync(join(tmpdir(), 'openrouter-config-'));
  try {
    const path = join(root, 'config.json');
    writeFileSync(path, JSON.stringify({ llm: { provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3', openrouter: { providerPreferences: { order: ['z-ai'] } } } }));
    const loaded = buildUserConfig(path);
    expect(loaded.llm.openrouter?.providerPreferences).toEqual({ order: ['z-ai'] });
    const savedPath = join(root, 'saved.json');
    saveUserConfig(loaded, savedPath);
    expect(buildUserConfig(savedPath).llm.openrouter?.providerPreferences).toEqual({ order: ['z-ai'] });
    const bodies: any[] = [];
    await withRealProviderFakeFetchDevice([{ url: 'https://openrouter.ai/api/v1/chat/completions', method: 'POST', response: (request) => {
      bodies.push(JSON.parse(request.body ?? 'null'));
      return new Response('data: [DONE]\n\n', { status: 200 });
    } }], async () => {
      for await (const _ of getProviderForConfig({ ...loaded, llm: { ...loaded.llm, apiKey: 'test-key' } }).streamChat!(messages, { tools })) { /* consume */ }
      expect(bodies[0].provider).toEqual({ require_parameters: true, allow_fallbacks: true, order: ['z-ai'] });
      expect(bodies[0].usage).toEqual({ include: true });
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Kimi schema sanitizer is pure, recursively removes $ref siblings and tuple items', () => {
  const original = structuredClone(schema);
  expect(sanitizeToolSchemaForKimi(schema)).toEqual({
    type: 'object', properties: {
      a: { $ref: '#/x' },
      b: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 },
    },
  });
  expect(schema).toEqual(original);
});

test('Grok schema sanitizer converts tuple items recursively and preserves tuple constraints', () => {
  const tuple = {
    type: 'object',
    properties: {
      position: {
        type: 'array',
        items: [{ type: 'number', minimum: -1000 }, { type: 'number', maximum: 1000 }],
        minItems: 2,
        maxItems: 2,
        additionalItems: false,
      },
      label: { type: 'array', items: { type: 'string' } },
    },
    required: ['position'],
  };
  const original = structuredClone(tuple);
  expect(sanitizeToolSchemaForGrok(tuple)).toEqual({
    type: 'object',
    properties: {
      position: {
        type: 'array',
        prefixItems: [{ type: 'number', minimum: -1000 }, { type: 'number', maximum: 1000 }],
        minItems: 2,
        maxItems: 2,
        items: false,
      },
      label: { type: 'array', items: { type: 'string' } },
    },
    required: ['position'],
  });
  expect(tuple).toEqual(original);
  expect(isOpenRouterGrokModel('openrouter/x-ai/grok-4.1-fast')).toBe(true);
  expect(isOpenRouterGrokModel('x-ai/grok-4.1-fast')).toBe(true);
  expect(isOpenRouterGrokModel('z-ai/glm-5.3')).toBe(false);
});

test('OpenRouter Grok wire tools convert all five Higgsfield tuple definitions only on that route', async () => {
  const toolsWithPositions: LLMToolSpec[] = [
    'ae_add_text_layer', 'ae_add_shape_layer', 'ae_modify_layer', 'ae_import_image', 'ae_add_mask',
  ].map((name) => ({
    name,
    description: name,
    parameters: {
      type: 'object',
      properties: {
        position: {
          type: 'array',
          items: [{ type: 'number', minimum: -8192 }, { type: 'number', minimum: -8192 }],
          minItems: 2,
          maxItems: 2,
        },
        opacity: { type: 'number', minimum: 0, maximum: 1 },
      },
      required: ['position'],
    },
  }));
  const grok = (await captureRequest('openrouter', 'openrouter/x-ai/grok-4.1-fast', undefined, toolsWithPositions)).body;
  expect(grok.tools).toHaveLength(5);
  for (const tool of grok.tools) {
    const parameters = tool.function.parameters;
    expect(parameters.properties.position.prefixItems).toEqual([
      { type: 'number', minimum: -8192 }, { type: 'number', minimum: -8192 },
    ]);
    expect(parameters.properties.position.minItems).toBe(2);
    expect(parameters.properties.position.maxItems).toBe(2);
    expect(parameters.properties.opacity).toEqual({ type: 'number', minimum: 0, maximum: 1 });
    expect(parameters.required).toEqual(['position']);
  }
  const glm = (await captureRequest('openrouter', 'openrouter/z-ai/glm-5.3', undefined, toolsWithPositions)).body;
  expect(glm.tools[0].function.parameters.properties.position.items).toHaveLength(2);
  expect(glm.tools[0].function.parameters.properties.position.prefixItems).toBeUndefined();
});

test('only OpenRouter moonshotai tools are sanitized in the serialized request', async () => {
  const kimi = (await captureRequest('openrouter', 'openrouter/moonshotai/kimi-k3')).body;
  expect(kimi.model).toBe('moonshotai/kimi-k3');
  expect(kimi.tools[0].function.parameters.properties.a).toEqual({ $ref: '#/x' });
  expect(kimi.tools[0].function.parameters.properties.b.items).toEqual({ type: 'string' });
  for (const [provider, model] of [
    ['openrouter', 'openrouter/z-ai/glm-5.3'],
    ['openai', 'gpt-5.6'],
    ['grok', 'grok-4.7'],
    ['local', 'local-model'],
  ]) {
    const { body, url } = await captureRequest(provider!, model!);
    if (provider === 'grok') expect(url).toBe('https://fake-grok.invalid/v1/chat/completions');
    expect(body.tools[0].function.parameters.properties.a).toEqual({ $ref: '#/x', description: 'd' });
    expect(body.tools[0].function.parameters.properties.b.items).toEqual(schema.properties.b.items);
    if (provider !== 'openrouter') expect(body.provider).toBeUndefined();
  }
  expect(schema.properties.a.description).toBe('d');
});

test('OpenRouter upstream Provider returned error retries and labels debug.log openrouter', async () => {
  const logs: Array<{ category: string; event: string; data: any }> = [];
  const log = spyOn(debug, 'log').mockImplementation((category, event, data) => {
    logs.push({ category, event, data });
  });
  const urls: string[] = [];
  let calls = 0;
  try {
    await withRealProviderFakeFetchDevice([{ url: 'https://openrouter.ai/api/v1/chat/completions', method: 'POST', response: (request) => {
      urls.push(request.url);
      calls++;
      return calls === 1
        ? new Response('{"error":"Provider returned error"}', { status: 502 })
        : new Response('data: [DONE]\n\n', { status: 200 });
    } }], async () => {
      const config = { llm: { provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3', apiKey: 'test-key' } } as UserConfig;
      for await (const _ of getProviderForConfig(config).streamChat!(messages)) { /* consume */ }
      expect(urls[0]).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(calls).toBe(2);
      expect(logs.some(l => l.category === 'llm.retry' && l.event === 'retry' && l.data.provider === 'openrouter')).toBe(true);
    });
  } finally {
    log.mockRestore();
  }
});

test('non-OpenRouter upstream error body retains its terminal 400 policy and label', async () => {
  const logs: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
  const log = spyOn(debug, 'log').mockImplementation((category, event, data) => {
    logs.push({ category, event, data: (data ?? {}) as Record<string, unknown> });
  });
  let calls = 0;
  try {
    await withRealProviderFakeFetchDevice([{ url: 'https://api.openai.com/v1/chat/completions', method: 'POST', response: () => {
      calls++;
      return new Response('{"error":"Provider returned error"}', { status: 400 });
    } }], async () => {
      const config = { llm: { provider: 'openai', model: 'gpt-5.6', apiKey: 'test-key' } } as UserConfig;
      await expect((async () => {
        for await (const _ of getProviderForConfig(config).streamChat!(messages)) { /* consume */ }
      })()).rejects.toMatchObject({ status: 400, provider: 'openai' });
      // b95b24c53c: format errors stop without a speculative retry.
      expect(calls).toBe(1);
      expect(logs).toContainEqual({ category: 'llm.retry', event: 'abort',
        data: { provider: 'openai', status: 400, reason: 'non-retryable-format-error' } });
      expect(logs.some(l => l.category === 'llm.retry' && l.event === 'retry')).toBe(false);
    });
  } finally {
    log.mockRestore();
  }
});

test.each([
  { error: 'Provider returned error' },
  { error: { message: 'Provider returned error' } },
])('OpenRouter upstream error body %j retries as overloaded even when the HTTP status is not 5xx', async (errorBody) => {
  const logs: Array<{ category: string; event: string; data: any }> = [];
  const log = spyOn(debug, 'log').mockImplementation((category, event, data) => {
    logs.push({ category, event, data });
  });
  let calls = 0;
  try {
    await withRealProviderFakeFetchDevice([{ url: 'https://openrouter.ai/api/v1/chat/completions', method: 'POST', response: () => {
      calls++;
      return calls === 1
        ? Response.json(errorBody, { status: 400 })
        : new Response('data: [DONE]\n\n', { status: 200 });
    } }], async () => {
      const config = { llm: { provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3', apiKey: 'test-key' } } as UserConfig;
      for await (const _ of getProviderForConfig(config).streamChat!(messages)) { /* consume */ }
      expect(calls).toBe(2);
      expect(logs.some(l => l.category === 'llm.retry' && l.event === 'retry' && l.data.provider === 'openrouter' && l.data.category === 'overloaded')).toBe(true);
    });
  } finally {
    log.mockRestore();
  }
});

test('llm.openrouter keeps providerPreferences and fallbackModel together through save → reload', () => {
  const root = mkdtempSync(join(tmpdir(), 'openrouter-config-both-'));
  try {
    const path = join(root, 'config.json');
    writeFileSync(path, JSON.stringify({ llm: { provider: 'openai-codex', openrouter: {
      providerPreferences: { order: ['z-ai'] }, fallbackModel: 'openrouter/z-ai/glm-5.3-flash',
    } } }));
    const loaded = buildUserConfig(path);
    expect(loaded.llm.openrouter).toEqual({ providerPreferences: { order: ['z-ai'] }, fallbackModel: 'openrouter/z-ai/glm-5.3-flash' });
    const savedPath = join(root, 'saved.json');
    saveUserConfig(loaded, savedPath);
    expect(buildUserConfig(savedPath).llm.openrouter).toEqual(loaded.llm.openrouter);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
