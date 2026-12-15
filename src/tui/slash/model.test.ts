import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { clearSessionTierOverride, getSessionTierOverride } from '../../model-tier/session-override.js';
import { resolveLlmTier } from '../../model-tier/tier-resolver.js';
import { NEXT_TUI_INPUT_CONTEXT, resolveNextTuiRoute } from '../core/registry.js';
import { applyNextTuiModelSelection, applyNextTuiModelTier, nextTuiModelArgCandidates, parseNextTuiModelCommand, writeBusySeatModel } from './model.js';
import { clearSessionProvider, getSessionProvider } from '../../tui-client/session-provider.js';
import { loadLlmCatalog } from '../../kit/resource-facts/llm-catalog.js';

const sessionId = 'next-tui-model-command-session';

afterEach(() => clearSessionTierOverride(sessionId));

describe('NEXT-TUI-SLASH-MODEL', () => {
  test('the registry routes /model and /provider to the same CORE command', () => {
    expect(resolveNextTuiRoute('/model fast', NEXT_TUI_INPUT_CONTEXT)?.id).toBe('model');
    expect(resolveNextTuiRoute('/provider deep', NEXT_TUI_INPUT_CONTEXT)?.id).toBe('model');
  });

  test('fast, normal, and deep map to the shared model-tier ladder', () => {
    expect(parseNextTuiModelCommand('/model fast')).toMatchObject({ kind: 'tier', choice: 'fast', tier: 'budget', label: 'fast' });
    expect(parseNextTuiModelCommand('/model normal')).toMatchObject({ kind: 'tier', choice: 'normal', tier: 'balanced', label: 'normal' });
    expect(parseNextTuiModelCommand('/model deep')).toMatchObject({ kind: 'tier', choice: 'deep', tier: 'best', label: 'deep' });
    expect(parseNextTuiModelCommand('/provider 보통')).toMatchObject({ kind: 'tier', choice: 'normal', tier: 'balanced' });
  });

  test('a tier choice changes the active session override consumed by CORE turns', () => {
    const parsed = parseNextTuiModelCommand('/model deep');
    expect(parsed.kind).toBe('tier');
    if (parsed.kind !== 'tier') throw new Error('expected a tier command');
    applyNextTuiModelTier(sessionId, parsed.tier, parsed.choice);
    expect(getSessionTierOverride(sessionId)).toMatchObject({ llm: 'best', rationale: 'next TUI /model deep' });
    expect(resolveLlmTier(undefined, 'openai-codex', { sessionId })).toMatchObject({ tier: 'best', source: 'session-override' });
  });

  test('invalid model names fail with usage and legacy provider actions remain available', () => {
    expect(parseNextTuiModelCommand('/model weird')).toMatchObject({ kind: 'invalid', message: expect.stringContaining('/model <fast|normal|deep>') });
    expect(parseNextTuiModelCommand('/model constructor').kind).toBe('invalid');
    expect(parseNextTuiModelCommand('/model __proto__').kind).toBe('invalid');
    expect(parseNextTuiModelCommand('/provider models openai-codex')).toEqual({ kind: 'provider', providerCommand: 'models openai-codex' });
    expect(parseNextTuiModelCommand('/provider use grok')).toEqual({ kind: 'provider', providerCommand: 'use grok' });
  });
});

test('busy seat model selection writes the desired ledger without claiming it is observed', () => {
  const { mkdtempSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const route = loadLlmCatalog().models.flatMap((model) => model.routes).find((r) => r.provider === 'agy' && r.channel === 'acp');
  if (!route) throw new Error('catalog has no ACP route for the seat backend');
  const root = mkdtempSync(join(tmpdir(), 'slash-model-'));
  try {
    const { readSeatModelView } = require('../../seat/seat-model-desired.js');
    const model = `${route.provider}:${route.modelId}`;
    expect(writeBusySeatModel(`/model ${model}`, { seat: 'SIM', stateRoot: root })).toMatchObject({ ok: true, model });
    expect(readSeatModelView(root, 'SIM')).toMatchObject({ state: 'pending', desired: { model } });
    expect(writeBusySeatModel('/provider models', { seat: 'SIM', stateRoot: root })).toBeNull();
    expect(writeBusySeatModel('/model deep', { seat: 'SIM', stateRoot: root })).toBeNull();
    expect(writeBusySeatModel(`/model ${model}`, { seat: '', stateRoot: root })).toBeNull();
    expect(writeBusySeatModel(`/model ${model}`, { seat: 'invalid seat', stateRoot: root })).toMatchObject({ ok: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('TUI-MODEL-SWITCH-EASY — one slash line switches, and an explicit choice outranks a speed tier', () => {
  // No seat identity in these cases (a seat would write the world ledger): cleared before each test, restored after.
  const SEAT_KEYS = ['ELANOUS_TRACK', 'ELANOUS_SEAT', 'ELANOUS_ELS_WS'] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => { for (const k of SEAT_KEYS) { saved[k] = process.env[k]; delete process.env[k]; } });
  afterEach(() => { for (const k of SEAT_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  test('bare /model lists; short names resolve through the catalog; /provider keeps its old shapes', () => {
    expect(parseNextTuiModelCommand('/model')).toEqual({ kind: 'list' });
    expect(parseNextTuiModelCommand('/model terra')).toMatchObject({ kind: 'provider', providerCommand: 'use openai-codex gpt-6.1-terra' });
    const agyClaude = parseNextTuiModelCommand('/model agy claude');
    expect(agyClaude).toMatchObject({ kind: 'provider', providerCommand: expect.stringMatching(/^use auto agy:claude-/u) });
    expect(parseNextTuiModelCommand('/model openrouter some-vendor/some-model')).toMatchObject({ kind: 'provider', providerCommand: 'use openrouter some-vendor/some-model' });
    expect(parseNextTuiModelCommand('/provider')).toEqual({ kind: 'provider', providerCommand: '' });
    expect(parseNextTuiModelCommand('/provider list')).toEqual({ kind: 'provider', providerCommand: 'list' });
  });

  test('`/model deep` then `/model luna` runs luna (live 12-14: it ran gpt-6.1-sol) — the receipt names it', async () => {
    const sid = 'tui-model-switch-easy-tier';
    try {
      applyNextTuiModelTier(sid, 'best', 'deep');
      expect(getSessionTierOverride(sid)).toBeDefined();
      const applied = await applyNextTuiModelSelection(sid, 'use openai-codex gpt-6-luna');
      expect(getSessionTierOverride(sid)).toBeUndefined();
      expect(getSessionProvider(sid)).toEqual({ provider: 'openai-codex', model: 'gpt-6-luna' });
      expect(applied.status).toContain('Model → gpt-6-luna (codex subscription) · applies next request');
    } finally { clearSessionProvider(sid); clearSessionTierOverride(sid); }
  });

  test('`/provider use grok` (no model) names the provider default in the receipt, not «grok:default»', async () => {
    const sid = 'tui-model-switch-easy-provider-default';
    try {
      const applied = await applyNextTuiModelSelection(sid, 'use grok');
      expect(applied.status).toContain('Model → grok-4.7 (grok subscription) · applies next request');
    } finally { clearSessionProvider(sid); clearSessionTierOverride(sid); }
  }, 15_000);

  test('a busy seat records the catalog id of a two-word name', () => {
    const { mkdtempSync, rmSync } = require('node:fs');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const root = mkdtempSync(join(tmpdir(), 'slash-model-two-word-'));
    try {
      const written = writeBusySeatModel('/model agy claude', { seat: 'SIM', stateRoot: root });
      expect(written).toMatchObject({ ok: true, model: expect.stringMatching(/^agy:claude-/u) });
      expect(writeBusySeatModel('/model openrouter some-vendor/some-model', { seat: 'SIM', stateRoot: root })).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('TUI-MODEL-SWITCH-EASY E3: `/model de` offers the speed tier first and `/model deep` already means something (Enter keeps it)', () => {
  expect(nextTuiModelArgCandidates('de')[0]).toEqual({ value: '/model deep', description: 'speed tier best · same model family' });
  expect(parseNextTuiModelCommand('/model deep').kind).toBe('tier');
  expect(parseNextTuiModelCommand('/model ag').kind).toBe('invalid'); // ambiguous → Enter takes the highlighted name
});
