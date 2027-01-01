// ACP-FALLBACK-SUBSCRIPTION (CEO 12-03 13:2x approved · ACP parity matrix row 14) — a subscription brain that runs out moves only
// to another subscription brain (uses.yaml subscription_fallback.order), never to a paid metered API.
// Fake ACP servers stand in for the CLIs; HTTP is a trap. Expectations are literals, not product constants.
import { GLM_MODEL } from '../src/kit/resource-facts/glm-model.js';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import { debug } from '../src/debug/log';
import * as brainHook from '../src/kit/brain-door/llm-hook';
import { lintLlmPack } from '../src/kit/resource-facts/llm-pack-lint';
import { readLlmPackRaw } from '../src/kit/resource-facts/llm-pack';
import type { LlmRouteFact } from '../src/kit/resource-facts/types';
import { _remainingFallbackProviderNamesForTest, streamLLMWithTools, type LLMMessage } from '../src/llm';
import { ACP_LLM_BACKENDS, type AcpLlmBackendId } from '../src/llm/acp-llm/backends';
import { AcpLlmPool, defaultPoolPolicy } from '../src/llm/acp-llm/pool';
import { makeAcpLlmProvider } from '../src/llm/acp-llm/provider';
import { _setAcpLlmInnerProviderForTest, acpLlmProviderForModel } from '../src/llm/acp-llm/route';
import { liveSubscriptionFallback, orderLoginsSubscriptionFirst, planSubscriptionFallback } from '../src/llm/acp-llm/subscription-fallback';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const GB = 1024 ** 3;
const user = (content: string): LLMMessage => ({ role: 'user', content });
const route = (provider: string, model: string, cost: LlmRouteFact['cost']): LlmRouteFact => ({ provider, accounts: ['default'], engine: provider, model, cost });

const pools: AcpLlmPool[] = [];
const originalFetch = globalThis.fetch;
const originalMode = process.env.ELANOUS_LLM_MODE;
let fetches: string[] = [];
beforeEach(() => {
  process.env.ELANOUS_LLM_MODE = 'real';
  fetches = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetches.push(String(url));
    throw new Error('no HTTP provider may be called after a subscription brain fails');
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = originalMode;
  _setAcpLlmInnerProviderForTest('agy', null);
  _setAcpLlmInnerProviderForTest('claude', null);
  await Promise.all(pools.splice(0).map((p) => p.dispose()));
});

function fakeBackend(backend: AcpLlmBackendId, env: Record<string, string> = {}): void {
  const profile = { ...ACP_LLM_BACKENDS[backend], spec: async () => FAKE };
  const pool = new AcpLlmPool(profile, {
    policy: { ...defaultPoolPolicy(16 * GB), startProbeMs: 3_000, sessionOpenMs: 3_000 },
    env: backend === 'claude' ? { FAKE_ACP_LLM_FLAVOR: 'claude', ...env } : env,
    readRssMb: async () => 100,
  });
  pools.push(pool);
  _setAcpLlmInnerProviderForTest(backend, makeAcpLlmProvider(backend, { pool, installed: () => true }));
}
const routerEvents = (event: string) => debug.events(2000).filter((e) => e.category === 'llm.router' && e.event === event);

describe('the policy: subscription → subscription only', () => {
  test('a plan keeps subscription routes in order, one per provider, and rejects paid or unknown steps', () => {
    const routes = {
      'claude-acp': route('claude', 'opus', 'subscription'),
      'gemini-acp': route('agy', 'gemini-4-hydrogen-high', 'subscription'),
      'terra-default': route('codex', 'gpt-6.1-terra', 'subscription'),
      'terra-team': route('codex', 'gpt-6.1-terra', 'subscription'),
      'grok': route('grok', 'grok-4.7', 'subscription'),
      'glm-openrouter': route('openrouter', `z-ai/${GLM_MODEL}`, 'credits'),
      'glm-plan': route('zai', GLM_MODEL, 'subscription'),
    };
    expect(planSubscriptionFallback(['claude-acp', 'route:gemini-acp', 'glm-openrouter', 'terra-default', 'terra-team', 'grok', 'glm-plan', 'nope'], routes)).toEqual({
      steps: [
        { route: 'claude-acp', provider: 'acp:claude', model: 'claude:opus' },
        { route: 'gemini-acp', provider: 'acp:agy', model: 'agy:gemini-4-hydrogen-high' },
        { route: 'terra-default', provider: 'openai-codex', model: 'gpt-6.1-terra' },
        { route: 'grok', provider: 'grok', model: 'grok-4.7' },
        { route: 'glm-plan', provider: 'glm', model: GLM_MODEL },
      ],
      rejected: [
        { route: 'glm-openrouter', reason: 'not-subscription' },
        { route: 'nope', reason: 'unknown-route' },
      ],
    });
  });

  test('the shipped policy rotates codex subscription → agy ACP → grok subscription → GLM plan → claude ACP (CEO 12-13: Claude last)', () => {
    expect(liveSubscriptionFallback().steps.map((s) => `${s.provider} ${s.model}`)).toEqual([
      'openai-codex gpt-6.1-terra', 'acp:agy agy:gemini-4-hydrogen-high', 'grok grok-4.7', `glm ${GLM_MODEL}`, 'acp:claude claude:opus',
    ]);
  });

  test('onboarding orders logins by the same ladder: subscriptions first, a paid key never ahead of a signed-in subscription', () => {
    const plan = { steps: [
      { route: 'terra-default', provider: 'openai-codex' as const, model: 'gpt-6.1-terra' },
      { route: 'claude-acp', provider: 'acp:claude' as const, model: 'claude:opus' },
      { route: 'gemini-acp', provider: 'acp:agy' as const, model: 'agy:gemini-4-hydrogen-high' },
      { route: 'grok', provider: 'grok' as const, model: 'grok-4.7' },
    ] };
    const rows = [
      { provider: 'anthropic', auth: 'apikey' },
      { provider: 'grok', auth: 'oauth' },
      { provider: 'antigravity', auth: 'agent-cli' },
      { provider: 'claude-code', auth: 'agent-cli', agent: { method: 'claude.ai' } },
      { provider: 'openai-codex', auth: 'apikey' },
      { provider: 'openai-codex', auth: 'oauth' },
      { provider: 'ollama', auth: 'local' },
    ];
    expect(orderLoginsSubscriptionFirst(rows, plan).map((r) => `${r.provider}/${r.auth}`)).toEqual([
      'openai-codex/oauth', 'claude-code/agent-cli', 'antigravity/agent-cli', 'grok/oauth',
      'anthropic/apikey', 'openai-codex/apikey', 'ollama/local',
    ]);
    expect(orderLoginsSubscriptionFirst([{ provider: 'anthropic', auth: 'apikey' }, { provider: 'claude-code', auth: 'agent-cli', agent: { method: 'api_key' } }], plan)
      .map((r) => r.provider)).toEqual(['anthropic', 'claude-code']);
  });

  test('lint refuses a paid step in subscription_fallback.order', () => {
    const { raw } = readLlmPackRaw();
    const bad = { ...raw!, uses: { ...raw!.uses, subscription_fallback: { order: ['claude-acp', 'glm-openrouter'] } } };
    expect(lintLlmPack(bad).filter((l) => l.includes('subscription_fallback'))).toEqual([
      'uses.yaml subscription_fallback.order: step glm-openrouter: not a subscription route — a subscription brain never falls back to a paid API',
    ]);
    expect(lintLlmPack(raw!).filter((l) => l.includes('subscription_fallback'))).toEqual([]);
  });

  test('the brain grades carry Gemini (agy hydrogen) before grok and Claude ACP last (CEO 12-13 · apex on the terra accounts, CEO 12-19)', () => {
    const grades = ((readLlmPackRaw().raw!.uses.uses as Record<string, Record<string, unknown>>)['loop-voice']!.grades) as Record<string, unknown[]>;
    const ids = (g: string) => grades[g]!.map((s) => (typeof s === 'string' ? s : `route:${(s as { route: string }).route}`));
    expect(ids('apex')).toEqual(['route:terra-default', 'route:terra-team', 'route:terra-third', 'route:gemini-acp', 'route:grok', 'route:claude-acp']);
    expect(ids('brain-high')).toEqual(['route:terra-default', 'route:gemini-acp', 'route:grok', 'route:claude-acp']);
    expect(ids('brain-base')).toEqual(['route:luna-default', 'route:luna-openrouter']);
  });
});

describe('the router walks the subscription ladder after an ACP failure', () => {
  // Codex comes first in the ladder (12-03 17:3x) — these scenes are about the ACP steps, so the host's own
  // ChatGPT/Codex login must not be visible: an empty state dir, codex home and HOME.
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    const empty = mkdtempSync(join(tmpdir(), 'acp-fallback-no-codex-'));
    for (const key of ['HOME', 'CODEX_HOME', 'ELANOUS_STATE_DIR', 'XDG_CONFIG_HOME']) { saved[key] = process.env[key]; process.env[key] = empty; }
  });
  // Since 12-22 a Claude login that nobody measured does not take over a turn (NO-SILENT-PAID-FALLBACK): these scenes have a measured one.
  let brainOut: ReturnType<typeof spyOn<typeof brainHook, 'brainOutHere'>>;
  beforeEach(() => { brainOut = spyOn(brainHook, 'brainOutHere').mockImplementation(() => null); });
  afterEach(() => {
    brainOut.mockRestore();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });

  test('after acp:claude, candidates start at acp:agy and never name a paid provider', () => {
    fakeBackend('agy');
    const names = _remainingFallbackProviderNamesForTest(['acp:claude']);
    expect(names[0]).toBe('acp:agy');
    for (const n of names) expect(['acp:agy', 'openai-codex', 'grok', 'glm']).toContain(n);
  });

  test('agy not signed in → the turn moves to claude ACP and answers · no HTTP call', async () => {
    fakeBackend('agy', { FAKE_ACP_LLM_AUTH: '1' });
    fakeBackend('claude');
    let text = '';
    const resolved: string[] = [];
    const answer = await streamLLMWithTools([user('MARK:echo hello')], { onText: (d) => { text += d; }, dispatchTool: async () => 'unused' }, {
      initialProvider: acpLlmProviderForModel('agy:gemini-4-hydrogen-high')!, onResolvedProvider: (p, m) => resolved.push(`${p} ${m}`),
      tools: [{ name: 'get_time', description: 'Local time', parameters: { type: 'object', properties: {} } }],
    });
    expect(routerEvents('provider-fallback').at(-1)?.data).toMatchObject({ blockedProvider: 'acp:agy', fallbackProvider: 'acp:claude' });
    expect(answer.length).toBeGreaterThan(0);
    expect(text.length).toBeGreaterThan(0);
    expect(resolved[0]).toBe('acp:agy agy:gemini-4-hydrogen-high');
    expect(fetches).toEqual([]);
  }, 30_000);

  test('agy not signed in and a Claude login nobody measured → the turn ends, nobody else is called', async () => {
    brainOut.mockRestore();
    fakeBackend('agy', { FAKE_ACP_LLM_AUTH: '1' });
    fakeBackend('claude');
    const resolved: string[] = [];
    const said = await streamLLMWithTools([user('MARK:echo hello')], { onText: () => {}, dispatchTool: async () => 'unused' }, {
      initialProvider: acpLlmProviderForModel('agy:gemini-4-hydrogen-high')!, onResolvedProvider: (p) => resolved.push(p), personReads: true,
    });
    expect(said).toContain('fallback candidates exhausted');
    expect(routerEvents('fallback-candidates').at(-1)?.data).toMatchObject({ candidates: [], skipped: expect.arrayContaining([{ step: 'route:claude-acp', provider: 'acp:claude', reason: 'brain-held' }]) });
    expect(resolved).not.toContain('acp:claude');
    expect(fetches).toEqual([]);
  }, 30_000);

  test('a tool-less turn walks the same ladder: agy not signed in → claude ACP answers · the screen names claude · no HTTP call', async () => {
    fakeBackend('agy', { FAKE_ACP_LLM_AUTH: '1' });
    fakeBackend('claude');
    let text = '';
    const statuses: string[] = [];
    const resolved: string[] = [];
    const answer = await streamLLMWithTools([user('MARK:echo hello')], {
      onText: (d) => { text += d; }, onStatus: (line) => statuses.push(line), dispatchTool: async () => 'unused',
    }, {
      initialProvider: acpLlmProviderForModel('agy:gemini-4-hydrogen-high')!, onResolvedProvider: (p) => resolved.push(p),
    });
    expect(routerEvents('provider-fallback').at(-1)?.data).toMatchObject({ blockedProvider: 'acp:agy', fallbackProvider: 'acp:claude' });
    expect(answer.length).toBeGreaterThan(0);
    expect(text.length).toBeGreaterThan(0);
    expect(statuses).toContain('⚠ 공급자 전환: acp:agy → acp:claude (subscription fallback)');
    expect(resolved.at(-1)).toBe('acp:claude');
    expect(fetches).toEqual([]);
  }, 30_000);

  test('a tool-less turn the caller pinned stays pinned: the vendor error ends it and no switch is announced', async () => {
    fakeBackend('agy', { FAKE_ACP_LLM_AUTH: '1' });
    fakeBackend('claude');
    const statuses: string[] = [];
    const err = await streamLLMWithTools([user('MARK:echo hello')], {
      onText: () => {}, onStatus: (line) => statuses.push(line), dispatchTool: async () => 'unused',
    }, { provider: acpLlmProviderForModel('agy:gemini-4-hydrogen-high')! }).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('Antigravity is not signed in on this machine. To use it, run `agy` once in a terminal and sign in with Google, then try again.');
    expect(statuses.filter((s) => s.includes('공급자 전환'))).toEqual([]);
    expect(fetches).toEqual([]);
  }, 30_000);
});
