import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertNoForbiddenCap12,
  isUnmeasuredTamedFamily,
  loadFamilyToolPolicy,
  resolveUnifiedTurnPolicy,
} from './family-tool-policy.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmpDir = () => { const d = mkdtempSync(join(tmpdir(), 'family-tool-policy-')); dirs.push(d); return d; };

describe('FAMILY-SPLIT-DROP unit contracts', () => {
  test('loadFamilyToolPolicy reads YAML SSOT and fails closed on cap 12 or missing unmeasured families', () => {
    const policy = loadFamilyToolPolicy();
    expect(policy.seatTurn).toEqual({
      maxTurns: 400, // Source: #41308 unified seat turn cap from graphs/policies/family-tool-policy.yaml
      repeatStopThreshold: 12,
      explorationForcedSynthesis: false,
      inspectBudgetExempt: true,
      dropMeasuredFamilyDiscipline: true,
    });
    expect(policy.memberChat).toEqual({
      maxTurns: 24, // Source: #41308 member-chat cap from graphs/policies/family-tool-policy.yaml (forbids cap 12)
      finalSynthesisWindow: 2,
      forbiddenCap: 12,
    });
    expect(policy.tamingPolicy.defaultExempt).toBe(true);
    expect(policy.tamingPolicy.unmeasuredTamedFamilies).toEqual(['gemini', 'local']);
    expect(policy.providerRequiredGuards).toEqual(['anthropic-tool-name', 'gemini-wire-schema', 'tool-name-charset']);

    const dir = tmpDir();
    const cap12Path = join(dir, 'cap12.yaml');
    writeFileSync(
      cap12Path,
      [
        'version: 1',
        'seat_turn: { max_turns: 400, repeat_stop_threshold: 12, exploration_forced_synthesis: false, inspect_budget_exempt: true, drop_measured_family_discipline: true }',
        'member_chat: { max_turns: 12, final_synthesis_window: 2, forbidden_cap: 12 }',
        'taming_policy: { default_exempt: true, unmeasured_tamed_families: [gemini, local] }',
        'provider_required_guards: [anthropic-tool-name, gemini-wire-schema, tool-name-charset]',
      ].join('\n'),
      'utf8',
    );
    expect(() => loadFamilyToolPolicy(cap12Path)).toThrow(/forbidden cap 12/);
  });

  test('design-driven exemption: gpt, open-weight, claude, codex, grok, other are exempt; only gemini and local retain taming', () => {
    for (const fam of ['gpt', 'open-weight', 'claude', 'codex', 'grok', 'other', undefined]) {
      expect(isUnmeasuredTamedFamily(fam)).toBe(false);
    }
    for (const fam of ['gemini', 'local']) {
      expect(isUnmeasuredTamedFamily(fam)).toBe(true);
    }
  });

  test('seat turn uses unified policy (400, repeat stop 12, no exploration cut, drops family discipline for measured families)', () => {
    for (const fam of ['gpt', 'open-weight', 'codex', 'claude', 'grok']) {
      const dec = resolveUnifiedTurnPolicy({ mode: 'seat', modelFamily: fam });
      expect(dec).toEqual({
        mode: 'seat',
        maxTurns: 400, // Source: #41308 unified seat turn cap from graphs/policies/family-tool-policy.yaml
        repeatStopThreshold: 12,
        finalSynthesisStartTurn: null,
        explorationExempt: true,
        inspectBudgetExempt: true,
        injectFamilyDiscipline: false,
        tamingRetained: false,
      });
    }
    const localDec = resolveUnifiedTurnPolicy({ mode: 'seat', modelFamily: 'local' });
    expect(localDec.tamingRetained).toBe(true);
    expect(localDec.injectFamilyDiscipline).toBe(true);
    expect(() => assertNoForbiddenCap12(12, 'test')).toThrow(/forbidden turn cap 12/);
  });

  test('member chat enforces cap 24 (never 12) and exempts measured families by design', () => {
    const gptDec = resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: 'gpt' });
    expect(gptDec).toMatchObject({
      mode: 'member-chat',
      maxTurns: 24, // Source: #41308 member-chat cap from graphs/policies/family-tool-policy.yaml (forbids cap 12)
      finalSynthesisStartTurn: 22,
      explorationExempt: true,
      inspectBudgetExempt: true,
      injectFamilyDiscipline: false,
    });

    // Attempting to pass forbidden cap 12 lifts safely to 24
    const lifted = resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: 'open-weight', requestedMaxTurns: 12 });
    expect(lifted.maxTurns).toBe(24);
    expect(lifted.finalSynthesisStartTurn).toBe(22);

    // Unmeasured gemini retains taming
    const geminiDec = resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: 'gemini' });
    expect(geminiDec.tamingRetained).toBe(true);
    expect(geminiDec.explorationExempt).toBe(false);
    expect(geminiDec.inspectBudgetExempt).toBe(false);
  });
});
