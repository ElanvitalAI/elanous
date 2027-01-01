// ACP-LLM-PR3-TUI-ROUTE — the Next TUI / core-turn path honors `agy:` / `claude:` model refs.
// One rule: an ACP model ref is a route. Whatever provider the session or config names, the turn
// runs on the vendor's ACP CLI (fake ACP server here), writes an `llm.call attempt` row naming it,
// and never falls back to an HTTP provider. Expectations are literals, not product constants.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import { extractRootProviderFlags } from '../src/cli/root-provider-flags';
import { debug } from '../src/debug/log';
import {
  _explainAndLogFallbackCandidatesForTest, _remainingFallbackProviderNamesForTest, getProviderForConfig, getProviderForConfigAsync,
  streamLLMWithTools, type LLMMessage,
} from '../src/llm';
import { ACP_LLM_BACKENDS, type AcpLlmBackendId } from '../src/llm/acp-llm/backends';
import type { AcpLlmError } from '../src/llm/acp-llm/errors';
import { AcpLlmPool, defaultPoolPolicy } from '../src/llm/acp-llm/pool';
import { makeAcpLlmProvider } from '../src/llm/acp-llm/provider';
import { _setAcpLlmInnerProviderForTest, acpLlmProviderForModel } from '../src/llm/acp-llm/route';
import { isRuntimeLlmModelCompatibleWithProvider } from '../src/llm/runtime-model-family';
import { inspectActiveProvider } from '../src/provider-summary';
import { configForSessionProviderTurn, parseSessionProvider } from '../src/tui-client/session-provider';
import type { UserConfig } from '../src/user-config/types';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const GB = 1024 ** 3;

const cfg = (provider: string, model: string): UserConfig => ({ llm: { provider, model } }) as unknown as UserConfig;
const user = (content: string): LLMMessage => ({ role: 'user', content });

const pools: AcpLlmPool[] = [];
const originalFetch = globalThis.fetch;
const originalMode = process.env.ELANOUS_LLM_MODE;
const originalPack = process.env.LLM_POLICY_PACK_DIR;
let fetches: string[] = [];
// These scenes pin the route (uses.yaml subscription_fallback.order: [] — the pre-ACP-FALLBACK-SUBSCRIPTION behaviour).
// The subscription ladder itself is test/acp-fallback-subscription.test.ts.
const PINNED_PACK = mkdtempSync(join(tmpdir(), 'acp-pinned-pack-'));
cpSync(join(import.meta.dir, '..', 'graphs', 'policies', 'llm'), PINNED_PACK, { recursive: true });
const usesPath = join(PINNED_PACK, 'uses.yaml');
const uses = readFileSync(usesPath, 'utf8');
const pinnedUses = uses.replace(/^(subscription_fallback:\n(?:[ \t]*#[^\n]*\n)*)  order: \[[^\]]*\]$/m, '$1  order: []');
if (pinnedUses === uses) throw new Error('Could not pin subscription_fallback.order in the test policy');
writeFileSync(usesPath, pinnedUses);

beforeEach(() => {
  process.env.LLM_POLICY_PACK_DIR = PINNED_PACK;
  // The fake-LLM default would answer instead of the route under test; ask for the real resolver.
  process.env.ELANOUS_LLM_MODE = 'real';
  fetches = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetches.push(String(url));
    throw new Error('no HTTP provider may be called on an ACP route');
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalPack === undefined) delete process.env.LLM_POLICY_PACK_DIR; else process.env.LLM_POLICY_PACK_DIR = originalPack;
  if (originalMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = originalMode;
  _setAcpLlmInnerProviderForTest('agy', null);
  _setAcpLlmInnerProviderForTest('claude', null);
  await Promise.all(pools.splice(0).map((p) => p.dispose()));
});

/** Point a backend's refs at the fake ACP server (the real CLI is never spawned). */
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

const attemptRows = () => debug.events(2000).filter((e) => e.category === 'llm.call' && e.event === 'attempt');
const routerEvents = (event: string) => debug.events(2000).filter((e) => e.category === 'llm.router' && e.event === event);

describe('one rule: an agy:/claude: model ref is the route, whatever the provider', () => {
  test('a configured provider does not win over the ref (TUI turn asks without a model argument)', () => {
    const claude = getProviderForConfig(cfg('anthropic', 'claude:claude-sonnet-5-5'));
    expect([claude.name, claude.defaultModel]).toEqual(['acp:claude', 'claude:claude-sonnet-5-5']);
    const agy = getProviderForConfig(cfg('gemini', 'agy:gemini-4-neon-high'));
    expect([agy.name, agy.defaultModel]).toEqual(['acp:agy', 'agy:gemini-4-neon-high']);
  });

  test('the REPL turn resolver (async) routes the same way', async () => {
    expect((await getProviderForConfigAsync(cfg('auto', 'agy:gemini-4-neon-low'))).name).toBe('acp:agy');
    expect((await getProviderForConfigAsync(cfg('openai-codex', 'claude:claude-opus-5-5'))).name).toBe('acp:claude');
  });

  test('a TUI session launched `--provider anthropic --model claude:…` → acp:claude for the turn', async () => {
    const turnCfg = await configForSessionProviderTurn(cfg('anthropic', 'claude-sonnet-5-5'), parseSessionProvider('anthropic', 'claude:claude-sonnet-5-5'));
    expect(turnCfg.llm.model).toBe('claude:claude-sonnet-5-5');
    expect((await getProviderForConfigAsync(turnCfg)).name).toBe('acp:claude');
  });

  test('a TUI session launched with only `--model agy:…` → provider auto carries the ref', () => {
    expect(extractRootProviderFlags(['--model', 'agy:gemini-4-neon-high'], new Set())).toEqual({ args: [], provider: 'auto', model: 'agy:gemini-4-neon-high' });
    expect(extractRootProviderFlags(['--model', 'gpt-6.1-terra'], new Set()).error).toBe('elanous: --model requires --provider');
  });

  test('unknown backend still errors: not an ACP ref, and `--provider agy` is still not a provider name', () => {
    expect(acpLlmProviderForModel('gemini:gemini-4-neon-high')).toBeNull();
    expect(getProviderForConfig(cfg('anthropic', 'claude-sonnet-5-5')).name).toBe('anthropic');
    expect(() => parseSessionProvider('agy', 'agy:gemini-4-neon-high')).toThrow('알 수 없는 provider: agy');
  });

  test('an ACP ref is compatible with any provider (no model-provider mismatch warning)', () => {
    expect(isRuntimeLlmModelCompatibleWithProvider('anthropic', 'agy:gemini-4-neon-high')).toBe(true);
    expect(isRuntimeLlmModelCompatibleWithProvider('grok', 'claude:claude-sonnet-5-5')).toBe(true);
    expect(isRuntimeLlmModelCompatibleWithProvider('grok', 'claude-sonnet-5-5')).toBe(false);
  });

  test('/status names the route, not the launch provider', () => {
    expect(inspectActiveProvider(cfg('anthropic', 'claude:claude-opus-5-5'))).toEqual({
      provider: 'acp:claude', model: 'claude:claude-opus-5-5', auth: 'oauth', authDetail: 'Claude Code subscription sign-in',
    });
  });

  test('an ACP route has no fallback candidates', () => {
    expect(_remainingFallbackProviderNamesForTest(['acp:agy'])).toEqual([]);
    expect(_explainAndLogFallbackCandidatesForTest(['acp:claude'], ['codex-rotate', 'grok'])).toEqual([]);
    expect(routerEvents('fallback-candidates').at(-1)?.data).toMatchObject({
      failedProvider: 'acp:claude', candidates: [], skipped: [{ step: 'acp-route', provider: 'acp:claude', reason: 'acp-route-pinned' }],
    });
  });
});

describe('the core-turn tool loop on an ACP route (fake ACP server)', () => {
  test('agy: the ref\'s model reaches the CLI · llm.call attempt says acp:agy · no HTTP', async () => {
    fakeBackend('agy');
    const before = attemptRows().length;
    const resolved: string[] = [];
    let text = '';
    await streamLLMWithTools([user('MARK:echo hello')], { onText: (d) => { text += d; }, dispatchTool: async () => 'unused' }, {
      initialProvider: acpLlmProviderForModel('agy:gemini-4-neon-low')!, onResolvedProvider: (p, m) => resolved.push(`${p} ${m}`),
    });
    expect((JSON.parse(text) as { model: string }).model).toBe('gemini-4-neon-low');
    expect(resolved[0]).toBe('acp:agy agy:gemini-4-neon-low');
    const rows = attemptRows().slice(before);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0]!.data).toMatchObject({ provider: 'acp:agy', model: 'agy:gemini-4-neon-low', host: null, billing: 'subscription' });
    expect(fetches).toEqual([]);
  }, 20_000);

  test('claude: tools run through the MCP bridge and the loop ends with the answer', async () => {
    fakeBackend('claude');
    const dispatched: string[] = [];
    let text = '';
    const tools = [
      { name: 'get_weather', description: 'Weather for a city', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } },
      { name: 'get_time', description: 'Local time in a city', parameters: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } } },
    ];
    const answer = await streamLLMWithTools([user('MARK:mcp weather and time in Seoul?')], {
      onText: (d) => { text += d; },
      dispatchTool: async (name, args) => { dispatched.push(`${name} ${JSON.stringify(args)}`); return name === 'get_weather' ? 'rain 12C' : '18:30'; },
    }, { initialProvider: acpLlmProviderForModel('claude:claude-sonnet-5-5')!, tools });
    expect(dispatched).toEqual(['get_weather {"city":"Seoul"}', 'get_time {"city":"Seoul"}']);
    expect(answer).toContain('Seoul: rain 12C · 18:30');
    expect(text).toContain('Seoul: rain 12C · 18:30');
    expect(attemptRows().at(-1)!.data).toMatchObject({ provider: 'acp:claude', model: 'claude:claude-sonnet-5-5' });
    expect(fetches).toEqual([]);
  }, 30_000);

  test('a completed Claude ACP answer logs the seat and session', async () => {
    fakeBackend('claude');
    const previousSeat = process.env.ELANOUS_TRACK;
    const sessionId = 'op-acp-completion';
    process.env.ELANOUS_TRACK = 'OP';
    try {
      await streamLLMWithTools([user('MARK:echo hello')], { onText: () => {}, dispatchTool: async () => 'unused' }, {
        initialProvider: acpLlmProviderForModel('claude:')!, sessionId,
      });
      expect(debug.events(2000).filter((e) => e.category === 'llm.response.complete').at(-1)?.data)
        .toMatchObject({ provider: 'claude-acp', seat: 'OP', sessionId, stopReason: 'end_turn' });
    } finally {
      if (previousSeat === undefined) delete process.env.ELANOUS_TRACK;
      else process.env.ELANOUS_TRACK = previousSeat;
    }
  }, 20_000);

  test('sign-in missing → auth_required reaches the caller · no fallback to an HTTP provider', async () => {
    fakeBackend('agy', { FAKE_ACP_LLM_AUTH: '1' });
    const fallbacksBefore = routerEvents('provider-fallback').length;
    const err = await streamLLMWithTools([user('hi')], { onText: () => {}, dispatchTool: async () => 'unused' }, {
      initialProvider: acpLlmProviderForModel('agy:gemini-4-neon-high')!,
      tools: [{ name: 'get_time', description: 'Local time', parameters: { type: 'object', properties: {} } }],
    }).then(() => null, (e: unknown) => e) as AcpLlmError;
    expect([err?.name, err?.kind, err?.status]).toEqual(['AcpLlmError', 'auth_required', 401]);
    expect(err.message).toBe('Antigravity is not signed in on this machine. To use it, run `agy` once in a terminal and sign in with Google, then try again.');
    expect(routerEvents('provider-fallback').length).toBe(fallbacksBefore);
    expect(fetches).toEqual([]);
  }, 20_000);
});
