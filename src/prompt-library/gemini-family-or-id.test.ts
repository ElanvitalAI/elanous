// GEMINI-FAMILY-OR-ID:
//   1. `getModelFamily` recognizes all three Gemini Neon id shapes
//      (`gemini-4-neon`, `google/gemini-4-neon`, `openrouter/google/gemini-4-neon`) as `'gemini'`
//      while preserving non-Gemini Google (`google/gemma-*`) and `local:` classifications.
//   2. `gemini-family-addendum.ts` separates common tool discipline from the member-only
//      analysis length floor (≥ 6,000 characters), and `buildUniversalPreamble` emits tool
//      discipline only for elanous seat prompts (zero 6,000-char length floor prose).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getModelFamily, getModelPromptAddon } from '../models/prompts.js';
import type { SeatLeadership } from '../seat/seat-leadership.js';
import { buildGeminiFamilyAddendum, buildGeminiSeatAddendum } from './gemini-family-addendum.js';
import { GEMINI_CHAT_VARIANT } from './providers/gemini.js';
import { resolveBuiltinChatVariant } from './registry.js';
import {
  buildUniversalPreamble,
  resetUniversalPreambleCache,
  setGlobalAnchorPathForTest,
} from './universal-preamble.js';

const NEON_IDS = [
  'gemini-4-neon',
  'google/gemini-4-neon',
  'openrouter/google/gemini-4-neon',
] as const;

const FORBIDDEN_SEAT_LENGTH_MARKERS = [
  '6,000',
  '6000',
  '6K chars',
  'Length floor',
  'Answer Depth — Override Your Conciseness Bias',
  'Conciseness Applies To Tool Narration, Not To Final Answer',
] as const;

const REQUIRED_TOOL_DISCIPLINE_MARKERS = [
  '# Gemini Behavioral Discipline',
  '## Use Tools — Do Not Answer From Memory',
  '## Tool Usage — Parallel By Default',
  '## Search → Read Pivot — Mandatory Within 2 Turns',
  '## Avoid Wasted Tokens — Do Not Re-Call With Same Args',
  '## Tool Calls Without Reasoning Text Is Also A Failure Mode',
] as const;

function joinText(msgs: ReturnType<typeof buildUniversalPreamble>): string {
  return msgs.map((m) => String(m.content)).join('\n\n');
}

describe('GEMINI-FAMILY-OR-ID — model family classification', () => {
  test('classifies all three neon id forms (and case/suffix variants) into gemini', () => {
    for (const id of [
      ...NEON_IDS,
      'gemini-4-neon-high',
      'GOOGLE/GEMINI-4-NEON',
      'OpenRouter/Google/Gemini-4-Neon',
      'google/gemini-3.1-pro-preview',
      'openrouter/google/gemini-3.1-pro-preview',
    ]) {
      expect(getModelFamily(id)).toBe('gemini');
      expect(resolveBuiltinChatVariant(id)).toBe(GEMINI_CHAT_VARIANT);
      expect(getModelPromptAddon(id)).toBe('');
    }
  });

  test('does not misclassify non-Gemini Google models, local ids, or empty inputs', () => {
    expect(getModelFamily('google/gemma-3-27b')).toBe('other');
    expect(getModelFamily('openrouter/google/gemma-2-9b-it')).toBe('other');
    expect(getModelFamily('local:gemini-dev')).toBe('local');
    expect(getModelFamily('openrouter/anthropic/gemini-proxy-claude')).toBe('claude');
    expect(getModelFamily('qwen/qwen3-coder-30b')).toBe('other');
    expect(getModelFamily('')).toBe('other');
    expect(getModelFamily(undefined)).toBe('other');
  });
});

describe('GEMINI-FAMILY-OR-ID — seat vs member Gemini addendum split', () => {
  let root = '';
  let cwd = '';
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gemini-family-or-id-'));
    cwd = join(root, 'seats', 'HAND-AGY-3');
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, 'AGENTS.local.md'), 'seat = HAND-AGY-3\n');
    setGlobalAnchorPathForTest(null);
    resetUniversalPreambleCache();
    for (const k of ['ELANOUS_ELS_PARENT_PANE', 'ELANOUS_ELS_WORKER_ID', 'ELANOUS_ELS_PARENT_SEAT']) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    setGlobalAnchorPathForTest(undefined);
    resetUniversalPreambleCache();
    rmSync(root, { recursive: true, force: true });
  });

  test('buildGeminiSeatAddendum carries tool discipline and zero 6,000-char member analysis lines', () => {
    const seatMsgs = buildGeminiSeatAddendum();
    expect(seatMsgs).toHaveLength(1);
    expect(seatMsgs[0]?.role).toBe('system');
    const seatText = String(seatMsgs[0]?.content);
    for (const marker of REQUIRED_TOOL_DISCIPLINE_MARKERS) {
      expect(seatText).toContain(marker);
    }
    for (const forbidden of FORBIDDEN_SEAT_LENGTH_MARKERS) {
      expect(seatText).not.toContain(forbidden);
    }

    const memberMsgs = buildGeminiFamilyAddendum();
    expect(memberMsgs).toHaveLength(1);
    const memberText = String(memberMsgs[0]?.content);
    expect(memberText.startsWith(`${seatText}\n\n## Answer Depth — Override Your Conciseness Bias`)).toBe(true);
    expect(memberText).toContain('Length floor: ≥ 6,000 characters');
  });

  test('all seat roles (hand, coordinator, space/kingdom leader) with any neon id get tool discipline and zero 6,000-char floor', () => {
    const spaceLeader: SeatLeadership = { kind: 'space', seat: 'TC', space: 'FED-A' };
    const kingdomLeader: SeatLeadership = { kind: 'kingdom', seat: 'JUD', kingdom: 'JUD' };

    for (const neonId of NEON_IDS) {
      const modelFamily = getModelFamily(neonId);
      expect(modelFamily).toBe('gemini');

      const handOut = joinText(buildUniversalPreamble({ cwd, modelFamily, enabledTools: ['Read'], seatRole: 'hand' }));
      const coordOut = joinText(buildUniversalPreamble({ cwd, modelFamily, enabledTools: ['Read'], seatRole: 'coordinator' }));
      const spaceOut = joinText(buildUniversalPreamble({ cwd, modelFamily, enabledTools: ['Read'], seatLeader: spaceLeader }));
      const kingdomOut = joinText(buildUniversalPreamble({ cwd, modelFamily, enabledTools: ['Read'], seatLeader: kingdomLeader }));

      for (const out of [handOut, coordOut, spaceOut, kingdomOut]) {
        for (const marker of REQUIRED_TOOL_DISCIPLINE_MARKERS) {
          expect(out).toContain(marker);
        }
        for (const forbidden of FORBIDDEN_SEAT_LENGTH_MARKERS) {
          expect(out).not.toContain(forbidden);
        }
      }
    }
  });

  test('worker tab env with gemini model omits member 6,000-char floor while keeping tool discipline', () => {
    process.env.ELANOUS_ELS_PARENT_PANE = 'pane-1';
    process.env.ELANOUS_ELS_WORKER_ID = 'worker-neon-1';
    process.env.ELANOUS_ELS_PARENT_SEAT = 'OP';

    const out = joinText(buildUniversalPreamble({
      cwd,
      modelFamily: getModelFamily('openrouter/google/gemini-4-neon'),
      enabledTools: ['Read'],
    }));
    for (const marker of REQUIRED_TOOL_DISCIPLINE_MARKERS) {
      expect(out).toContain(marker);
    }
    for (const forbidden of FORBIDDEN_SEAT_LENGTH_MARKERS) {
      expect(out).not.toContain(forbidden);
    }
  });

  test('member (non-seat) preamble with any neon id preserves both tool discipline and 6,000-char floor', () => {
    for (const neonId of NEON_IDS) {
      const out = joinText(buildUniversalPreamble({
        cwd,
        modelFamily: getModelFamily(neonId),
        enabledTools: ['Read'],
      }));
      for (const marker of REQUIRED_TOOL_DISCIPLINE_MARKERS) {
        expect(out).toContain(marker);
      }
      expect(out).toContain('Length floor: ≥ 6,000 characters');
      expect(out).toContain('## Answer Depth — Override Your Conciseness Bias');
    }
  });
});
