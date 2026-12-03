// ACP-PARITY-MODEL-REFS (내부 문서 `ACP-PARITY` §2b) — an `agy:`/`claude:` ref is usable wherever a
// model is chosen, and a tier choice on an ACP route stays on that subscription (never a paid HTTP model).
// Expectations are literals, not product constants.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import { AcpAgent } from '../src/acp/client';
import { streamLLM, type LLMProvider } from '../src/llm';
import { ACP_LLM_BACKENDS, acpModelForTier, type AcpLlmBackendId } from '../src/llm/acp-llm/backends';
import { AcpLlmPool, defaultPoolPolicy } from '../src/llm/acp-llm/pool';
import { makeAcpLlmProvider } from '../src/llm/acp-llm/provider';
import { _setAcpLlmInnerProviderForTest } from '../src/llm/acp-llm/route';
import { parseRoleLlmFlags } from '../src/llm/role-llm-cli';
import { liveRoleLlmDeps } from '../src/loop-agent/role-llm';
import { explicitTurnTier } from '../src/model-tier/turn-tier';
import { setSessionTierOverride } from '../src/model-tier/session-override';
import { planReviewProviderAttempts } from '../src/self-dev/review-provider-fallback';
import { resolveRoleLlm } from '../src/user-config';
import type { UserConfig } from '../src/user-config/types';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const GB = 1024 ** 3;
const pools: AcpLlmPool[] = [];
const originalFetch = globalThis.fetch;
const originalMode = process.env.ELANOUS_LLM_MODE;
let fetches: string[] = [];

beforeEach(() => {
  process.env.ELANOUS_LLM_MODE = 'real';
  fetches = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetches.push(String(url));
    throw new Error('no HTTP provider may be called on an ACP route');
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = originalMode;
  _setAcpLlmInnerProviderForTest('agy', null);
  _setAcpLlmInnerProviderForTest('claude', null);
  await Promise.all(pools.splice(0).map((p) => p.dispose()));
});

function fakeBackend(backend: AcpLlmBackendId): void {
  const pool = new AcpLlmPool({ ...ACP_LLM_BACKENDS[backend], spec: async () => FAKE }, {
    policy: { ...defaultPoolPolicy(16 * GB), startProbeMs: 3_000, sessionOpenMs: 3_000 },
    env: backend === 'claude' ? { FAKE_ACP_LLM_FLAVOR: 'claude' } : {},
    readRssMb: async () => 100,
  });
  pools.push(pool);
  _setAcpLlmInnerProviderForTest(backend, makeAcpLlmProvider(backend, { pool, installed: () => true }));
}

const cfg = (provider: string, model: string, extra: Record<string, unknown> = {}): UserConfig =>
  ({ llm: { provider, model }, ...extra }) as unknown as UserConfig;

describe('a tier on an ACP route stays on that subscription', () => {
  test('ladder: agy moves the effort suffix of the same model; claude moves between its aliases', () => {
    const tiers = ['budget', 'balanced', 'better', 'best', 'loaded'] as const;
    expect(tiers.map((t) => acpModelForTier('agy:gemini-4-hydrogen-high', t))).toEqual([
      'agy:gemini-4-hydrogen-low', 'agy:gemini-4-hydrogen-medium', 'agy:gemini-4-hydrogen-high', 'agy:gemini-4-hydrogen-high', 'agy:gemini-4-hydrogen-xhigh',
    ]);
    expect(tiers.map((t) => acpModelForTier('agy:gemini-4-neon', t))[0]).toBe('agy:gemini-4-neon-low');
    expect(tiers.map((t) => acpModelForTier('claude:claude-sonnet-5-5', t))).toEqual([
      'claude:haiku', 'claude:sonnet', 'claude:sonnet', 'claude:opus', 'claude:opus',
    ]);
    expect(acpModelForTier('gpt-6.1-terra', 'best')).toBeNull();
  });

  test('/model fast|deep on an agy: session picks the agy ladder, not the HTTP tier table', () => {
    const sid = `acp-tier-${Date.now()}`;
    setSessionTierOverride(sid, { llm: 'budget', rationale: 'test /model fast' });
    expect(explicitTurnTier(cfg('auto', 'agy:gemini-4-hydrogen-high'), sid)?.model).toBe('agy:gemini-4-hydrogen-low');
    setSessionTierOverride(sid, { llm: 'best', rationale: 'test /model deep' });
    expect(explicitTurnTier(cfg('anthropic', 'claude:claude-sonnet-5-5'), sid)?.model).toBe('claude:opus');
  });
});

describe('roles follow the ref', () => {
  test('--role-llm takes a subscription model ref as a model pin', () => {
    const parsed = parseRoleLlmFlags(['review=claude:claude-opus-5-5', 'implement=agy:gemini-4-hydrogen-high']);
    expect(parsed).toEqual({ ok: true, overrides: { review: { model: 'claude:claude-opus-5-5' }, implement: { model: 'agy:gemini-4-hydrogen-high' } } });
    expect(parseRoleLlmFlags(['review=nonsense:x']).ok).toBe(false);
  });

  test('with llm.model = agy:… a role baseline and a tier-only role stay on agy', () => {
    const config = cfg('auto', 'agy:gemini-4-hydrogen-high');
    expect(resolveRoleLlm('review', { config, overrides: {}, env: {} }).model.startsWith('agy:gemini-4-hydrogen-')).toBe(true);
    expect(resolveRoleLlm('planning', { config, overrides: { planning: { tier: 'budget' } }, env: {} }).model).toBe('agy:gemini-4-hydrogen-low');
    // A role that names its provider is off the route — the provider's own ladder.
    expect(resolveRoleLlm('planning', { config, overrides: { planning: { provider: 'anthropic', tier: 'budget' } }, env: {} }).model.startsWith('agy:')).toBe(false);
  });

  test('a loop-agent voice route with provider agy is the agy ACP route', () => {
    fakeBackend('agy');
    const p = liveRoleLlmDeps().provider('agy' as never, 'gemini-4-neon-high') as { name?: string } | null;
    expect(p?.name).toBe('acp:agy');
  });

  test('a reviewer named by an ACP ref is planned on that subscription (not «model-unknown»)', () => {
    const plan = planReviewProviderAttempts({ label: 'primary', model: 'claude:claude-opus-5-5' }, []);
    expect(plan.attempts.map((a) => [a.model, a.provider?.name])).toEqual([['claude:claude-opus-5-5', 'acp:claude']]);
  });
});

describe('a caller that pins an HTTP provider still reaches the ACP route for an ACP ref', () => {
  test('streamLLM(provider: anthropic stub, model: agy:…) answers from agy, no HTTP call', async () => {
    fakeBackend('agy');
    const http: LLMProvider = {
      name: 'anthropic', defaultModel: 'claude-sonnet-5-5', available: () => true,
      async *chat() { throw new Error('the pinned HTTP provider must not answer an ACP ref'); },
    };
    const resolved: string[] = [];
    const r = await streamLLM([{ role: 'user', content: 'MARK:plain say hello' }], () => {}, {
      provider: http, model: 'agy:gemini-4-neon-high', onResolvedProvider: (name: string, model: string) => resolved.push(`${name} ${model}`),
    } as never);
    expect(typeof r).toBe('string');
    expect(resolved[0]).toBe('acp:agy agy:gemini-4-neon-high');
    expect(fetches).toEqual([]);
  }, 20_000);
});

describe('a full model id selects the adapter option with that display name', () => {
  test('claude-sonnet-5-5 → «Sonnet 5.5» (alias sonnet); exact ids still win', async () => {
    const agent = new AcpAgent({ backendId: 'claude', backendSpec: FAKE, log: () => {} });
    const state = { currentModelId: 'default', availableModels: [
      { modelId: 'default', name: 'Default (recommended)' }, { modelId: 'opus', name: 'Opus 5.5' },
      { modelId: 'sonnet', name: 'Sonnet 5.5' }, { modelId: 'claude-sonnet-5', name: 'Sonnet 5' },
    ] };
    (agent as unknown as { sessionModels: Map<string, unknown> }).sessionModels.set('s1', state);
    const set: string[] = [];
    (agent as unknown as { setSessionModel: (sid: string, id: string) => Promise<void> }).setSessionModel = async (_sid, id) => { set.push(id); };
    expect((await agent.selectSessionModel('s1', 'claude-sonnet-5-5'))?.modelId).toBe('sonnet');
    expect((await agent.selectSessionModel('s1', 'claude-sonnet-5'))?.modelId).toBe('claude-sonnet-5');
    expect((await agent.selectSessionModel('s1', 'opus'))?.modelId).toBe('opus');
    expect(set).toEqual(['sonnet', 'claude-sonnet-5', 'opus']);
  });
});
