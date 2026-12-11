import { afterEach, describe, expect, test } from 'bun:test';
import { clearSessionTierOverride, getSessionTierOverride } from '../../model-tier/session-override.js';
import { resolveLlmTier } from '../../model-tier/tier-resolver.js';
import { NEXT_TUI_INPUT_CONTEXT, resolveNextTuiRoute } from '../core/registry.js';
import { applyNextTuiModelTier, parseNextTuiModelCommand, writeBusySeatModel } from './model.js';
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
