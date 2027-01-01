// NO-SILENT-PAID-FALLBACK — a turn that began on a subscription tries the other subscriptions first, says so when it starts paying,
// and stops instead when `fallback_credits` is false. The 12-22 hand tabs: codex sign-in refused / GLM 429 → OpenRouter credits.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { _explainAndLogFallbackCandidatesForTest, _providerSwitchLineForTest, type LLMProvider } from '../../llm.js';
import { _setAcpLlmInnerProviderForTest } from '../../llm/acp-llm/route.js';
import { liveBrainDoor } from '../brain-door/live.js';
import { overlayPath } from './llm-accounts.js';
import { paidFallbackAllowed, paysCredits } from './paid-provider.js';

const ENV = ['LLM_ACCOUNT_POLICY_PACK', 'ELANOUS_LLM_MODE', 'OPENROUTER_API_KEY', 'ZAI_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_HOME', 'HOME', 'ELANOUS_PAID_FALLBACK'] as const;
const CHAIN = ['codex-credits', 'openrouter'];
let saved: Record<string, string | undefined> = {};
let home = '';
const acp = (up: boolean): LLMProvider => ({ name: 'fixture', available: () => up } as unknown as LLMProvider);
const credits = (on: boolean): void => {
  mkdirSync(dirname(overlayPath()), { recursive: true });
  writeFileSync(overlayPath(), `fallback_credits: ${on}\n`);
};

let held: { mockRestore(): void };
beforeEach(() => {
  held = spyOn(liveBrainDoor(), 'holdNow').mockReturnValue(null); // the door is one per process: another file's failure is not this scene's
  saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
  home = mkdtempSync(join(tmpdir(), 'paid-fallback-'));
  delete process.env.LLM_ACCOUNT_POLICY_PACK;
  for (const k of ENV.filter(name => name.endsWith('_API_KEY'))) delete process.env[k];
  Object.assign(process.env, { ELANOUS_LLM_MODE: 'real', OPENROUTER_API_KEY: 'fixture', CODEX_HOME: join(home, '.codex'), HOME: home, ELANOUS_PAID_FALLBACK: '1' });
  setElanousConfigDir(join(home, 'state'));
  _setAcpLlmInnerProviderForTest('agy', acp(false));
  _setAcpLlmInnerProviderForTest('claude', acp(false));
});
afterEach(() => {
  held.mockRestore();
  _setAcpLlmInnerProviderForTest('agy', null);
  _setAcpLlmInnerProviderForTest('claude', null);
  resetElanousConfigDir();
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  rmSync(home, { recursive: true, force: true });
});

test('a codex hand tab moves to a signed-in subscription before OpenRouter credits', () => {
  _setAcpLlmInnerProviderForTest('agy', acp(true));
  expect(_explainAndLogFallbackCandidatesForTest(['openai-codex'], CHAIN, { use: 'implement' })).toEqual(['acp:agy', 'openrouter']);
});

test('no subscription left: credits go on by default, and one switch turns that into a stop', () => {
  expect(paidFallbackAllowed()).toBe(true);
  expect(_explainAndLogFallbackCandidatesForTest(['openai-codex'], CHAIN, { use: 'implement' })).toEqual(['openrouter']);
  credits(false);
  expect(paidFallbackAllowed()).toBe(false);
  expect(_explainAndLogFallbackCandidatesForTest(['openai-codex'], CHAIN, { use: 'implement' })).toEqual([]);
});

test('Claude is a step only when the whole door says yes: past its stop line, a forbidden account or an unmeasured login is walked past', () => {
  _setAcpLlmInnerProviderForTest('claude', acp(true));
  const door = liveBrainDoor();
  const ask = spyOn(door, 'ask').mockImplementation(i => ({ ok: false, role: i.role, host: 'h', refused: 'claude:all models 81% used ≥ cap 80%', skipped: [], allOut: false }));
  try {
    expect(_explainAndLogFallbackCandidatesForTest(['openai-codex'], CHAIN, { use: 'implement' })).toEqual(['openrouter']);
    expect(ask.mock.calls[0]![0].candidates!.every(c => c.provider === 'claude')).toBe(true);
    ask.mockImplementation(() => ({ ok: true } as never));
    expect(_explainAndLogFallbackCandidatesForTest(['openai-codex'], CHAIN, { use: 'implement' })).toEqual(['acp:claude', 'openrouter']);
  } finally { ask.mockRestore(); }
});

test('a paid brain somebody picked is not stopped by the switch', () => {
  credits(false);
  expect(_explainAndLogFallbackCandidatesForTest(['openrouter'], ['openrouter', 'openai-codex'])).not.toContain('acp:agy');
  expect(paysCredits('openrouter')).toBe(true);
  expect(paysCredits('openai-codex')).toBe(false);
  expect(paysCredits('local')).toBe(false);
});

test('the screen says it when a subscription turn starts to cost money', () => {
  expect(_providerSwitchLineForTest('openai-codex', 'openrouter', 'quota')).toContain('유료 openrouter');
  expect(_providerSwitchLineForTest('openai-codex', 'acp:agy', 'quota')).not.toContain('유료');
});
