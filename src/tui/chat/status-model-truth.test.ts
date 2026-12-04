import { afterEach, expect, test } from 'bun:test';
import { clearSessionTierOverride, setSessionTierOverride } from '../../model-tier/session-override.js';
import { explicitTurnTier } from '../../model-tier/turn-tier.js';
import { extractSessionProviderTurnConfig } from '../../repl/session-provider-turn.js';
import { clearSessionProvider, parseSessionProvider, setSessionProvider } from '../../tui-client/session-provider.js';
import { getUserConfig } from '../../user-config/reader.js';
import { nextTuiFooterModel, resolveNextTuiSelection } from './status-model.js';

const id = 'status-model-truth-test';
afterEach(() => { clearSessionTierOverride(id); clearSessionProvider(id); });

test('selected provider is merged before tier resolution and explicit tier beats selected model', () => {
  const config = { ...getUserConfig(), llm: { ...getUserConfig().llm, provider: 'glm' as const, model: 'glm-5' }, modelTier: undefined };
  const choice = parseSessionProvider('openai-codex', 'gpt-6.1-terra');
  setSessionProvider(id, choice);
  setSessionTierOverride(id, { llm: 'best', rationale: 'test' });
  const turn = extractSessionProviderTurnConfig(config, choice, true);
  expect(explicitTurnTier(turn, id)?.model).toBe('gpt-6.1-sol');
  expect(resolveNextTuiSelection(id, null, config)).toEqual({ provider: 'openai-codex', model: 'gpt-6.1-sol' });
  expect(nextTuiFooterModel(id, 'openai-codex/gpt-6.1-sol', 'openai-codex/gpt-6.1-terra', 'gpt-6.1-terra')).toBe('openai-codex/gpt-6.1-sol');
  clearSessionTierOverride(id);
  expect(explicitTurnTier(turn, id)).toBeUndefined();
  expect(resolveNextTuiSelection(id, null, config)).toEqual({ provider: 'openai-codex', model: 'gpt-6.1-terra' });
  expect(nextTuiFooterModel(id, 'openai-codex/gpt-6.1-terra', 'openai-codex/gpt-6.1-sol', 'gpt-6.1-sol')).toBe('openai-codex/gpt-6.1-terra');
});

test('configured surface tier also uses the selected provider tier map', () => {
  const base = getUserConfig();
  const config = { ...base, llm: { ...base.llm, provider: 'glm' as const, model: 'glm-5' }, modelTier: { ...base.modelTier, llm: 'best' as const } };
  const choice = parseSessionProvider('openai-codex', 'gpt-6.1-terra');
  setSessionProvider(id, choice);
  const turn = extractSessionProviderTurnConfig(config, choice, true);
  expect(explicitTurnTier(turn, id)?.model).toBe('gpt-6.1-sol');
  expect(resolveNextTuiSelection(id, null, config).model).toBe('gpt-6.1-sol');
});
