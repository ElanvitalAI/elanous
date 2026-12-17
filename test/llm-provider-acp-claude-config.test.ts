// LLM-PROVIDER-ACP-CLAUDE-CONFIG — `llm.provider: acp:claude` is a real provider value.
// It loads as itself and the turn resolves to the ACP Claude route, never to auto or grok.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideProviderForConfig, getProviderForConfig } from '../src/llm';
import { buildUserConfig, CONFIG_LLM_PROVIDER_NAMES, RUNTIME_LLM_PROVIDER_NAMES, resetUserConfig } from '../src/user-config';
import { setUserConfigOverlay, type UserConfig } from '../src/user-config';

function config(provider: string, model?: string): UserConfig {
  return {
    skillRouter: {
      autoRoute: false, autoRouteCountdownMs: 1000, llmFallback: false, keywordScoreThreshold: 2,
      llmConfidenceThreshold: 0.5, autoRouteMinScore: 1, autoRouteRequireAutoTrigger: true,
    },
    llm: { provider: provider as UserConfig['llm']['provider'], ...(model ? { model } : {}) },
    skills: { activeSet: 'opencode', dirs: [] },
    obsidian: { vault: '/tmp/v' },
    telegram: { enabled: false, allowedUsers: [] },
    onboarding: { completed: false, version: 0 },
    raw: {},
  } as unknown as UserConfig;
}

describe('llm.provider accepts acp:claude', () => {
  test('the config and runtime allow-lists name acp:claude', () => {
    expect(CONFIG_LLM_PROVIDER_NAMES).toContain('acp:claude');
    expect(RUNTIME_LLM_PROVIDER_NAMES).toContain('acp:claude');
  });

  test('a saved acp:claude loads as acp:claude with the claude:sonnet brain', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-claude-cfg-'));
    const path = join(dir, 'config.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, JSON.stringify({ llm: { provider: 'acp:claude' } }));
    resetUserConfig();
    const loaded = buildUserConfig(path);
    expect(loaded.llm.provider).toBe('acp:claude');
    expect(loaded.llm.model).toBe('claude:sonnet');
  });

  test('an unknown provider is still dropped to auto', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-claude-bad-'));
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ llm: { provider: 'not-a-provider' } }));
    resetUserConfig();
    expect(buildUserConfig(path).llm.provider).toBe('auto');
  });

  test('selecting acp:claude routes to ACP Claude, not auto or grok', () => {
    const cfg = config('acp:claude', 'claude:sonnet');
    setUserConfigOverlay(null);
    const decision = decideProviderForConfig(cfg);
    expect(decision.provider).toBe('acp:claude');
    expect(decision.model).toBe('claude:sonnet');
    const routed = getProviderForConfig(cfg);
    expect(routed.name).toBe('acp:claude');
    expect(routed.defaultModel).toBe('claude:sonnet');
  });

  test('a bare Claude model id does not move acp:claude onto the paid anthropic API', () => {
    // bun test injects the fake provider unless the run says it wants the real decision.
    const prior = process.env.ELANOUS_LLM_MODE;
    process.env.ELANOUS_LLM_MODE = 'real';
    try {
      const decision = decideProviderForConfig(config('acp:claude', 'claude-opus-5-5'));
      expect(decision.provider).toBe('acp:claude');
      expect(decision.model).toBe('claude-opus-5-5');
    } finally {
      if (prior === undefined) delete process.env.ELANOUS_LLM_MODE;
      else process.env.ELANOUS_LLM_MODE = prior;
    }
  });
});
