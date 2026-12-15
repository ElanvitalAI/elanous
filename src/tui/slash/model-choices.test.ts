// TUI-MODEL-SWITCH-EASY — one slash line per switch: names come from catalog routes, `<provider> <model>` passes through,
// availability colors rows without reading a credential, and the receipt names the model and any hold.
import { describe, expect, test } from 'bun:test';
import type { CatalogModel, CatalogRoute, LlmCatalog } from '../../kit/resource-facts/llm-catalog.js';
import { resolveSeatModelId } from '../../seat/seat-model-desired.js';
import {
  buildModelChoices, modelAppliedLine, modelArgCandidates, modelChoiceState, modelListLines, resolveModelArgs, shortHold,
  type ModelAvailability,
} from './model-choices.js';

const route = (model: string, name: string, provider: string, channel: CatalogRoute['channel'], billing: CatalogRoute['billing'], modelId = model): CatalogRoute =>
  ({ name, provider, channel, billing, modelId, deprecatedAliases: [], model });
const model = (id: string, family: string, aliases: string[], routes: CatalogRoute[]): CatalogModel =>
  ({ id, family, version: '1', label: id, aliases, status: 'active', brainGrade: 'A', context: null, price: null, thinking: false, routes } as unknown as CatalogModel);

const catalog: LlmCatalog = {
  path: 'test-catalog.yaml', defaults: {},
  models: [
    model('gpt-6.1-terra', 'gpt', [], [route('gpt-6.1-terra', 'terra', 'openai-codex', 'cli', 'subscription')]),
    model('gpt-6-luna', 'gpt', [], [route('gpt-6-luna', 'luna', 'openai-codex', 'cli', 'subscription'),
      route('gpt-6-luna', 'or-luna', 'openrouter', 'api', 'credit', 'openai/gpt-6-luna')]),
    model('claude-opus-5-5', 'claude', ['opus'], [route('claude-opus-5-5', 'claude-acp', 'claude', 'acp', 'subscription', 'opus'),
      route('claude-opus-5-5', 'agy-claude-opus', 'agy', 'acp', 'subscription', 'claude-opus-5-5-high')]),
    model('grok-4.7', 'grok', [], [route('grok-4.7', 'grok', 'grok', 'cli', 'subscription')]),
    model('gemini-4-hydrogen', 'gemini', ['hydrogen'], [route('gemini-4-hydrogen', 'gemini-acp', 'agy', 'acp', 'subscription', 'gemini-4-hydrogen-high'),
      route('gemini-4-hydrogen', 'or-hydrogen', 'openrouter', 'api', 'credit', 'google/gemini-4-hydrogen')]),
    model('gemini-4-carbon', 'gemini', ['carbon'], [route('gemini-4-carbon', 'gemini-carbon-high', 'agy', 'acp', 'subscription', 'gemini-4-carbon-high')]),
  ],
};
const providerDefaults = { auto: '', 'openai-codex': 'gpt-6.1-terra', grok: 'grok-4.7', openrouter: 'openrouter/z-ai/glm-5.3', gemini: 'gemini-3.8-flash', 'hq-proxy': 'gpt-6.1-terra' };
const deps = { resolve: (name: string) => resolveSeatModelId(name, { catalog }), providerDefaults };
const choices = buildModelChoices({ catalog, ...deps });
const pick = (args: string) => {
  const r = resolveModelArgs(args, choices, deps);
  return r.ok ? `${r.choice.selection.provider} ${r.choice.selection.model}` : `invalid: ${r.message}`;
};

describe('TUI-MODEL-SWITCH-EASY — names', () => {
  test('subscription CLIs by route name, ACP backends by short names, API routes with the provider first', () => {
    expect(choices.map((c) => c.name)).toEqual([
      'terra', 'luna', 'grok', 'agy', 'agy claude', 'agy carbon', 'claude', 'openrouter luna', 'openrouter hydrogen', 'openrouter', 'gemini']);
    expect(choices.find((c) => c.name === 'agy')?.aliases).toEqual(['agy hydrogen']);
    expect(choices.find((c) => c.name === 'agy claude')?.aliases).toEqual(['agy opus']);
    expect(choices.some((c) => c.name === 'hq-proxy' || c.name === 'auto')).toBe(false);
  });

  test('every one-line form the CEO named resolves to the session selection `/provider use` sets', () => {
    expect(pick('terra')).toBe('openai-codex gpt-6.1-terra');
    expect(pick('luna')).toBe('openai-codex gpt-6-luna');
    expect(pick('agy')).toBe('auto agy:gemini-4-hydrogen-high');
    expect(pick('agy claude')).toBe('auto agy:claude-opus-5-5-high');
    expect(pick('AGY   Claude')).toBe('auto agy:claude-opus-5-5-high');
    expect(pick('claude')).toBe('auto claude:opus');
    expect(pick('grok')).toBe('grok grok-4.7');
    expect(pick('openrouter hydrogen')).toBe('openrouter google/gemini-4-hydrogen');
    expect(pick('gemini')).toBe('gemini gemini-3.8-flash');
  });

  test('ids the catalog door knows still work; a raw provider/model pair passes through; a unique prefix completes', () => {
    expect(pick('agy:claude-opus-5-5')).toBe('auto agy:claude-opus-5-5');
    expect(pick('opus')).toBe('auto claude:opus');
    expect(pick('openai-codex:gpt-6.1-terra')).toBe('openai-codex gpt-6.1-terra');
    expect(pick('openrouter deepseek/deepseek-v4.1')).toBe('openrouter deepseek/deepseek-v4.1');
    expect(pick('ter')).toBe('openai-codex gpt-6.1-terra');
  });

  test('an unknown or ambiguous name says what is close and where the list is — never a silent no-op', () => {
    expect(pick('ag')).toBe('invalid: Unknown model "ag" · did you mean: agy · agy claude · agy carbon · /model lists every choice');
    expect(pick('weird')).toBe('invalid: Unknown model "weird" · /model lists every choice');
    expect(pick('agy nothing-here')).toContain('invalid: Unknown model "agy nothing-here"');
    expect(pick('hq-proxy x')).toContain('invalid');
  });
});

describe('TUI-MODEL-SWITCH-EASY — availability, list and receipt', () => {
  const availability: ModelAvailability = {
    credentialed: new Set(['openai-codex', 'grok', 'openrouter']),
    agentCli: { agy: null, claude: true },
    held: (runtime) => runtime === 'acp:claude' ? 'quota on the account since 2026-12-14 02:29Z until 2026-12-18 00:00Z — limit' : null,
  };
  const byName = (name: string) => choices.find((c) => c.name === name)!;

  test('ready · held · sign-in needed come from flags only (installed agy with unknown sign-in counts as ready)', () => {
    expect(modelChoiceState(byName('terra'), availability).kind).toBe('ready');
    expect(modelChoiceState(byName('agy'), availability).kind).toBe('ready');
    expect(modelChoiceState(byName('claude'), availability)).toMatchObject({ kind: 'held' });
    expect(modelChoiceState(byName('gemini'), availability)).toMatchObject({ kind: 'sign-in' });
    expect(modelChoiceState(byName('agy'), { ...availability, agentCli: {} }, () => 'run `agy`')).toEqual({ kind: 'sign-in', hint: 'run `agy`' });
    expect(modelChoiceState(byName('terra'), undefined).kind).toBe('unknown');
    expect(shortHold('quota on the account since 2026-12-14 02:29Z until 2026-12-18 00:00Z — limit')).toBe('quota until 12-18 00:00');
  });

  test('bare /model: the current model, ready names, held marked, signed-out names folded into one line', () => {
    const lines = modelListLines({ choices, current: { provider: 'openai-codex', model: 'gpt-6.1-terra' }, availability });
    expect(lines[0]).toBe('Model now: terra → gpt-6.1-terra (codex subscription)');
    expect(lines.find((l) => l.startsWith('  ✓ terra '))).toContain('← now');
    expect(lines.find((l) => l.includes('agy:claude-opus-5-5-high'))).toContain('✓ agy claude');
    expect(lines.find((l) => l.includes('claude:opus'))).toContain('⚠ claude');
    expect(lines.find((l) => l.includes('claude:opus'))).toContain('HELD: quota until 12-18 00:00');
    expect(lines.find((l) => l.startsWith('  ✗ sign-in needed:'))).toBe('  ✗ sign-in needed: gemini');
    expect(lines.at(-1)).toContain('/model <name> (Tab completes)');
    expect(modelListLines({ choices, availability, seat: 'MK' }).at(-1)).toContain('`eln seat model MK <id>`');
  });

  test('the receipt names model and route, and a held choice names a ready alternative', () => {
    expect(modelAppliedLine(byName('agy claude'), { kind: 'ready' })).toBe('Model → agy:claude-opus-5-5-high (agy subscription) · applies next request');
    expect(modelAppliedLine(byName('openrouter hydrogen'), { kind: 'ready' })).toBe('Model → openrouter:google/gemini-4-hydrogen (openrouter API key) · applies next request');
    expect(modelAppliedLine(byName('claude'), modelChoiceState(byName('claude'), availability), byName('agy claude')))
      .toBe('Model → claude:opus (claude subscription) · applies next request · ⚠ HELD quota until 12-18 00:00 — ready: /model agy claude');
  });

  test('Tab candidates: filtered as typed, value is the full command, state in the description', () => {
    expect(modelArgCandidates('agy', choices, availability).map((c) => c.value)).toEqual(['/model agy', '/model agy claude', '/model agy carbon']);
    expect(modelArgCandidates('cla', choices, availability).map((c) => c.value)).toEqual(['/model claude', '/model agy claude']);
    expect(modelArgCandidates('cla', choices, availability)[0]!.description).toContain('HELD');
    // Nothing typed: ready names first, held and signed-out ones after.
    const all = modelArgCandidates('', choices, availability, undefined, 20).map((c) => c.value);
    expect(all.indexOf('/model claude')).toBeGreaterThan(all.indexOf('/model openrouter'));
    expect(all.at(-1)).toBe('/model gemini');
  });
});
