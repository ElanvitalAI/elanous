import { describe, expect, test } from 'bun:test';
import { withFakeFetchDevice } from '../ux-sim/fake-fetch.js';
import { getProviderForConfig, type LLMProvider } from '../llm.js';
import { probeProvider } from '../llm/provider-probe.js';
import type { DetectedProvider } from '../llm/provider-detect.js';
import type { UserConfig } from '../user-config/types.js';
import { runLlmDetect, type LlmDetectDeps } from './llm-detect-cli.js';

const key = 'secret-test-key';
const candidates: DetectedProvider[] = [
  { provider: 'anthropic', auth: 'apikey', source: 'env:ANTHROPIC_API_KEY', available: true, rank: 3 },
  { provider: 'openai-codex', auth: 'oauth', source: 'codex-auth', available: true, rank: 0 },
  { provider: 'openrouter', auth: 'apikey', source: 'env:OPENROUTER_API_KEY', available: false, rank: 9 },
];
const config = (): UserConfig => ({ llm: { provider: 'auto', apiKey: key, model: 'old-model' } } as UserConfig);
const provider = (name: string): LLMProvider => ({
  name, defaultModel: `${name}-model`, available: () => true,
  chat: async function* () { yield 'OK'; },
});

function fixture() {
  const outputs: string[] = [];
  const saved: UserConfig[] = [];
  const attempted: string[] = [];
  const deps: LlmDetectDeps = {
    config,
    detect: async () => [...candidates],
    resolve: (entry) => provider(entry.provider),
    save: (cfg) => saved.push(cfg),
    output: (text) => outputs.push(text),
    // the shipped ladder order as an independent literal (uses.yaml subscription_fallback.order)
    subscriptionPlan: () => ({ steps: [
      { route: 'terra-default', provider: 'openai-codex', model: 'gpt-6.1-terra' },
      { route: 'claude-acp', provider: 'acp:claude', model: 'claude:opus' },
      { route: 'gemini-acp', provider: 'acp:agy', model: 'agy:gemini-4-hydrogen-high' },
      { route: 'grok', provider: 'grok', model: 'grok-4.7' },
    ] }),
  };
  return { outputs, saved, attempted, deps };
}

describe('llm detect CLI handler', () => {
  test('a signed-in subscription CLI ahead of a paid key: the paid key is neither probed nor applied; guides both CLI backends', async () => {
    const f = fixture();
    f.deps.detect = async () => [
      { provider: 'claude-code', auth: 'agent-cli', source: 'claude-auth-status', available: true, rank: 0,
        agent: { cli: 'claude', loggedIn: true, storedLoggedIn: true, method: 'claude.ai', via: 'claude-auth-status' } },
      { provider: 'antigravity', auth: 'agent-cli', source: 'agy-install', available: true, rank: 1,
        agent: { cli: 'agy', loggedIn: null, via: 'install-dir' } },
      { provider: 'openai', auth: 'apikey', source: 'env:OPENAI_API_KEY', available: true, rank: 2 },
    ];
    f.deps.resolve = (entry) => {
      f.attempted.push(entry.provider);
      if (entry.auth === 'agent-cli') throw new Error('agent must not resolve');
      return provider(entry.provider);
    };
    f.deps.probeProvider = async (p) => ({ success: true, durationMs: 1, model: p.defaultModel });
    const result = await runLlmDetect({ probe: true, apply: true }, f.deps);
    // A signed-in Claude plan comes before every paid key (ACP-FALLBACK-TOOLLESS); an explicit llm.model ('old-model') is kept.
    expect(f.attempted).toEqual([]);
    expect(result).toMatchObject({ selected: null, applied: false, subscriptionAhead: 'claude-code' });
    expect(result.candidates.every((row) => row.probe === undefined)).toBe(true);
    expect(f.saved).toEqual([]);
    expect(f.outputs).toContain('Your signed-in Claude subscription comes before paid API keys, so no API key was set up; configuration unchanged.');
    expect(f.outputs).toContain('agent  claude-code  logged-in (stored)  → elanous --model claude:sonnet');
    expect(f.outputs.some((line) => line.includes('--model agy:gemini-4-hydrogen-high'))).toBe(true);
    const json = fixture();
    json.deps.detect = f.deps.detect;
    await runLlmDetect({ json: true }, json.deps);
    expect(JSON.parse(json.outputs[0]!).candidates[0]).toMatchObject({
      agent: { cli: 'claude', loggedIn: true, storedLoggedIn: true, method: 'claude.ai', via: 'claude-auth-status' },
      command: 'elanous --model claude:sonnet',
    });
  });

  test('subscription logins come first in ladder order: grok sign-in is probed before a paid Anthropic key', async () => {
    const f = fixture();
    f.deps.detect = async () => [
      { provider: 'anthropic', auth: 'apikey', source: 'env:ANTHROPIC_API_KEY', available: true, rank: 3 },
      { provider: 'grok', auth: 'oauth', source: 'grok-auth', available: true, rank: 4 },
      { provider: 'openai-codex', auth: 'apikey', source: 'env:OPENAI_API_KEY', available: true, rank: 1 },
    ];
    f.deps.resolve = (entry) => { f.attempted.push(`${entry.provider}/${entry.auth}`); return provider(entry.provider); };
    f.deps.probeProvider = async (p) => ({ success: p.name === 'grok', durationMs: 1, model: p.defaultModel });
    const result = await runLlmDetect({ probe: true }, f.deps);
    expect(result.candidates.map((row) => `${row.provider}/${row.auth}`)).toEqual(['grok/oauth', 'openai-codex/apikey', 'anthropic/apikey']);
    expect(f.attempted).toEqual(['grok/oauth']);
    expect(result.selected).toBe('grok');
  });

  test('a Claude CLI signed in with an API key is not a subscription: the paid key path stays open', async () => {
    const f = fixture();
    f.deps.detect = async () => [
      { provider: 'claude-code', auth: 'agent-cli', source: 'claude-auth-status', available: true, rank: -2,
        agent: { cli: 'claude', loggedIn: true, storedLoggedIn: true, method: 'api_key', via: 'claude-auth-status' } },
      { provider: 'anthropic', auth: 'apikey', source: 'env:ANTHROPIC_API_KEY', available: true, rank: 3 },
    ];
    f.deps.probeProvider = async (p) => ({ success: true, durationMs: 1, model: p.defaultModel });
    const result = await runLlmDetect({ probe: true }, f.deps);
    expect(result.selected).toBe('anthropic');
    expect(result.subscriptionAhead).toBeUndefined();
  });

  test('Claude session-only login guides unattended use without changing JSON or other agent statuses', async () => {
    const f = fixture();
    f.deps.detect = async () => [
      { provider: 'claude-code', auth: 'agent-cli', source: 'claude-auth-status', available: true, rank: -2,
        agent: { cli: 'claude', loggedIn: true, storedLoggedIn: false, method: 'oauth_token', via: 'claude-auth-status' } },
      { provider: 'antigravity', auth: 'agent-cli', source: 'agy-install', available: true, rank: -1,
        agent: { cli: 'agy', loggedIn: null, via: 'install-dir' } },
    ];
    const result = await runLlmDetect({}, f.deps);
    expect(f.outputs).toContain('agent  claude-code  session token only — run `claude` then `/login` in a normal terminal for unattended use  → elanous --model claude:sonnet');
    expect(f.outputs).toContain('agent  antigravity  login unknown  → elanous --model agy:gemini-4-hydrogen-high');
    expect(result.candidates[0]?.agent).toEqual({
      cli: 'claude', loggedIn: true, storedLoggedIn: false, method: 'oauth_token', via: 'claude-auth-status',
    });
    const json = fixture();
    json.deps.detect = f.deps.detect;
    await runLlmDetect({ json: true }, json.deps);
    expect(JSON.parse(json.outputs[0]!).candidates[0].agent).toEqual(result.candidates[0]?.agent);
    expect(json.outputs[0]).not.toContain('session token only');
  });

  test('Claude without confirmed stored status keeps the existing logged-in, logged-out and unknown labels', async () => {
    const f = fixture();
    f.deps.detect = async () => [
      { provider: 'claude-code', auth: 'agent-cli', source: 'claude-auth-status', available: true, rank: -2,
        agent: { cli: 'claude', loggedIn: true, storedLoggedIn: null, method: 'claude.ai', via: 'claude-auth-status' } },
      { provider: 'claude-logged-out', auth: 'agent-cli', source: 'claude-auth-status', available: false, rank: -1,
        agent: { cli: 'claude', loggedIn: false, storedLoggedIn: false, via: 'claude-auth-status' } },
      { provider: 'claude-unknown', auth: 'agent-cli', source: 'path:claude', available: false, rank: 0,
        agent: { cli: 'claude', loggedIn: null, storedLoggedIn: null, via: 'path:claude' } },
    ];
    await runLlmDetect({}, f.deps);
    expect(f.outputs).toContain('agent  claude-code  logged-in (oauth)  → elanous --model claude:sonnet');
    expect(f.outputs).toContain('agent  claude-logged-out  logged-out  → elanous --model claude:sonnet');
    expect(f.outputs).toContain('agent  claude-unknown  login unknown  → elanous --model claude:sonnet');
  });

  test('--apply never overwrites an explicit llm.provider; it says so and saves nothing', async () => {
    const f = fixture();
    f.deps.config = () => ({ llm: { provider: 'grok', apiKey: key, model: 'old-model' } } as UserConfig);
    const result = await runLlmDetect({ apply: true, probe: true }, f.deps);
    expect(result).toMatchObject({ selected: 'openai-codex', applied: false, notApplied: 'llm.provider is already grok — left unchanged' });
    expect(f.saved).toHaveLength(0);
    expect(f.outputs).toContain('llm.provider is already grok — left unchanged');
  });

  test('renders ranked discoveries without probing or writing and JSON exposes no credentials', async () => {
    const f = fixture();
    const result = await runLlmDetect({}, f.deps);
    expect(result.candidates.map((row) => row.provider)).toEqual(['openai-codex', 'anthropic', 'openrouter']);
    expect(result.selected).toBeNull();
    expect(f.saved).toHaveLength(0);
    expect(f.outputs[0]).toStartWith('openai-codex');
    const json = fixture();
    await runLlmDetect({ json: true }, json.deps);
    expect(json.outputs).toHaveLength(1);
    expect(JSON.parse(json.outputs[0]!).candidates).toHaveLength(3);
    expect(json.outputs[0]).not.toContain(key);
  });

  test('bare OpenRouter probe selects provider and exposes measured Upstage model candidates', async () => {
    const f = fixture();
    f.deps.detect = async () => [{ provider: 'openrouter', auth: 'apikey',
      source: 'env:OPENROUTER_API_KEY', available: true, rank: 9 }];
    f.deps.discoverUpstageModels = async () => ['openrouter/upstage/solar-mini4', 'openrouter/upstage/solar-pro4'];
    f.deps.probeProvider = async (p) => ({ success: true, durationMs: 1, model: p.defaultModel });
    const result = await runLlmDetect({ probe: true, json: true }, f.deps);
    expect(result).toMatchObject({ selected: 'openrouter', applied: false,
      upstageCandidates: ['openrouter/upstage/solar-mini4', 'openrouter/upstage/solar-pro4'] });
    expect(f.outputs[0]).not.toContain(key);
  });

  test('OpenRouter /models wire IDs reach bare detect JSON through the real discovery source', async () => {
    const f = fixture();
    f.deps.detect = async () => [{ provider: 'openrouter', auth: 'apikey',
      source: 'env:OPENROUTER_API_KEY', available: true, rank: 9 }];
    await withFakeFetchDevice([{ url: 'https://openrouter.ai/api/v1/models', response: new Response(JSON.stringify({ data: [
          { id: 'upstage/solar-pro4', name: 'Solar Pro 4' },
          { id: 'z-ai/glm-5.3', name: 'GLM 5.3' },
          { id: 'upstage/solar-mini4', name: 'Solar Mini 4' },
        ] }), { status: 200, headers: { 'content-type': 'application/json' } }) }], async (device) => {
      const result = await runLlmDetect({ json: true }, f.deps);
      expect(result.upstageCandidates).toEqual(['openrouter/upstage/solar-mini4', 'openrouter/upstage/solar-pro4']);
      expect(JSON.parse(f.outputs[0]!).upstageCandidates).toEqual(result.upstageCandidates);
      expect(device.calls().map((call) => call.url)).toEqual(['https://openrouter.ai/api/v1/models']);
    });
  });

  test('catalogue failure is unmeasured, empty catalogue is empty, and absent OpenRouter makes no request', async () => {
    const f = fixture();
    f.deps.detect = async () => [{ provider: 'openrouter', auth: 'apikey',
      source: 'env:OPENROUTER_API_KEY', available: true, rank: 9 }];
    f.deps.discoverUpstageModels = async () => null;
    expect((await runLlmDetect({ json: true }, f.deps)).upstageCandidates).toBeNull();
    f.deps.discoverUpstageModels = async () => [];
    expect((await runLlmDetect({ json: true }, f.deps)).upstageCandidates).toEqual([]);
    f.deps.detect = async () => [{ provider: 'openai', auth: 'apikey',
      source: 'env:OPENAI_API_KEY', available: true, rank: 1 }];
    f.deps.discoverUpstageModels = async () => { throw new Error('must not query OpenRouter'); };
    expect((await runLlmDetect({ json: true }, f.deps)).upstageCandidates).toBeUndefined();
  });

  test('a higher-ranked successful probe does not wait for OpenRouter catalogue discovery', async () => {
    const f = fixture();
    f.deps.detect = async () => [
      { provider: 'openai', auth: 'apikey', source: 'env:OPENAI_API_KEY', available: true, rank: 1 },
      { provider: 'openrouter', auth: 'apikey', source: 'env:OPENROUTER_API_KEY', available: true, rank: 9 },
    ];
    f.deps.probeProvider = async (p) => ({ success: true, durationMs: 1, model: p.defaultModel });
    f.deps.discoverUpstageModels = async () => { throw new Error('must not query after OpenAI selection'); };
    expect(await runLlmDetect({ probe: true, json: true }, f.deps))
      .toMatchObject({ selected: 'openai', applied: false });
    expect(JSON.parse(f.outputs[0]!).upstageCandidates).toBeUndefined();
  });

  test('applying an OpenRouter selection does not wait for model catalogue discovery', async () => {
    const f = fixture();
    f.deps.config = () => ({ llm: { provider: 'auto' } } as UserConfig);
    f.deps.detect = async () => [{ provider: 'openrouter', auth: 'apikey',
      source: 'env:OPENROUTER_API_KEY', available: true, rank: 9 }];
    f.deps.probeProvider = async (p) => ({ success: true, durationMs: 1, model: p.defaultModel });
    f.deps.discoverUpstageModels = async () => { throw new Error('must not query before apply'); };
    expect(await runLlmDetect({ probe: true, apply: true, json: true }, f.deps))
      .toMatchObject({ selected: 'openrouter', applied: true });
    expect(f.saved[0]?.llm.provider).toBe('openrouter');
    expect(JSON.parse(f.outputs[0]!).upstageCandidates).toBeUndefined();
  });

  test('probe tries available candidates in rank order, stops on first success, never saves without --apply', async () => {
    const f = fixture();
    f.deps.probeProvider = async (p) => {
      f.attempted.push(p.name);
      return { success: p.name === 'anthropic', durationMs: 1, model: p.defaultModel,
        ...(p.name !== 'anthropic' ? { error: `failure ${key}` } : {}) };
    };
    const result = await runLlmDetect({ probe: true, json: true }, f.deps);
    expect(f.attempted).toEqual(['openai-codex', 'anthropic']);
    expect(result.selected).toBe('anthropic');
    expect(result.applied).toBe(false);
    expect(f.saved).toHaveLength(0);
    expect(f.outputs[0]).not.toContain(key);
    expect(JSON.parse(f.outputs[0]!).candidates[0].probe.error).toBe('probe failed');
  });

  test('--apply requires --probe and does not even perform discovery', async () => {
    const f = fixture();
    f.deps.detect = async () => { throw new Error('must not detect'); };
    const result = await runLlmDetect({ apply: true, json: true }, f.deps);
    expect(result).toMatchObject({ applied: false, selected: null, error: '--apply requires --probe' });
    expect(f.saved).toHaveLength(0);
  });

  test('--apply writes only llm.provider after a successful probe; keeps all other values', async () => {
    const f = fixture();
    f.deps.probeProvider = async (p) => {
      f.attempted.push(p.name);
      return { success: p.name === 'anthropic', durationMs: 1, model: p.defaultModel };
    };
    const result = await runLlmDetect({ apply: true, probe: true }, f.deps);
    expect(f.attempted).toEqual(['openai-codex', 'anthropic']);
    expect(result).toMatchObject({ selected: 'anthropic', applied: true });
    expect(f.saved).toHaveLength(1);
    expect(f.saved[0]?.llm).toEqual({ provider: 'anthropic', apiKey: key, model: 'old-model' });
  });

  test('failed probes and unavailable candidates never change provider', async () => {
    const f = fixture();
    f.deps.probeProvider = async (p) => {
      f.attempted.push(p.name);
      return { success: false, durationMs: 2, model: p.defaultModel, error: 'probe failed' };
    };
    const result = await runLlmDetect({ apply: true, probe: true }, f.deps);
    expect(f.attempted).toEqual(['openai-codex', 'anthropic']);
    expect(result).toMatchObject({ selected: null, applied: false });
    expect(f.saved).toHaveLength(0);
  });

  test('--apply probes the exact persisted credential, endpoint and model through the real provider', async () => {
    const calls: Array<{ url: string; authorization: string | null; model: string }> = [];
    const configured: UserConfig = {
      llm: {
        provider: 'auto', apiKey: 'sk-configured-only-for-openai',
        model: 'gpt-4o-mini', baseUrl: 'https://detect-probe.invalid/v1/chat/completions',
      },
    } as UserConfig;
    const saved: UserConfig[] = [];
    await withFakeFetchDevice([{ url: configured.llm.baseUrl!, method: 'POST', response: (request) => {
        const authorization = request.headers.authorization ?? null;
        const model = (JSON.parse(request.body ?? '{}') as { model: string }).model;
        calls.push({ url: request.url, authorization, model });
        if (request.url !== configured.llm.baseUrl || authorization !== `Bearer ${configured.llm.apiKey}` || model !== configured.llm.model) {
          return new Response('unexpected probe settings', { status: 401 });
        }
        return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n', {
          status: 200, headers: { 'content-type': 'text/event-stream' },
        });
      } }], async (device) => {
      const result = await runLlmDetect({ apply: true, probe: true }, {
        config: () => configured,
        detect: async () => [{ provider: 'openai', auth: 'apikey', source: 'env:OPENAI_API_KEY', available: true, rank: 0 }],
        save: (next) => saved.push(next),
        output: () => {},
      });
      expect(result).toMatchObject({ selected: 'openai', applied: true });
      expect(saved).toHaveLength(1);
      expect(saved[0]?.llm).toEqual({ ...configured.llm, provider: 'openai' });
      const persisted = getProviderForConfig(saved[0]!);
      expect(persisted.name).toBe('openai');
      expect((await probeProvider(persisted)).success).toBe(true);
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call).toEqual({
          url: configured.llm.baseUrl!, authorization: `Bearer ${configured.llm.apiKey}`, model: configured.llm.model!,
        });
      }
      expect(device.calls()).toHaveLength(2);
    });
  });

  test('--apply refuses a candidate when the persisted model routes it to another provider', async () => {
    const f = fixture();
    f.deps.resolve = undefined;
    f.deps.config = () => ({ llm: { provider: 'grok', model: 'grok-4.6', apiKey: key } } as UserConfig);
    f.deps.detect = async () => [{ provider: 'openai', auth: 'apikey', source: 'env:OPENAI_API_KEY', available: true, rank: 0 }];
    f.deps.probeProvider = async () => { throw new Error('must not probe the wrong provider'); };
    const result = await runLlmDetect({ apply: true, probe: true }, f.deps);
    expect(result).toMatchObject({ selected: null, applied: false });
    expect(f.saved).toHaveLength(0);
  });

  test('provider construction failure moves to the next usable candidate without leaking secrets', async () => {
    const f = fixture();
    f.deps.resolve = (entry) => {
      f.attempted.push(entry.provider);
      if (entry.provider === 'openai-codex') throw new Error(key);
      return provider(entry.provider);
    };
    f.deps.probeProvider = async (p) => ({ success: true, durationMs: 1, model: p.defaultModel });
    const result = await runLlmDetect({ apply: true, probe: true, json: true }, f.deps);
    expect(f.attempted).toEqual(['openai-codex', 'anthropic']);
    expect(result.selected).toBe('anthropic');
    expect(f.outputs[0]).not.toContain(key);
  });
});
