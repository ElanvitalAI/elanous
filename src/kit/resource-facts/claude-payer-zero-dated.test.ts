// Historical hold fixture. The live file no longer carries expired overrides.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { loadMix, payerFactors, type PaceRow } from './llm-mix.js';

const ROOT = join(import.meta.dir, '..', '..', '..');
const row = (provider: string, account: string, factor: number): PaceRow =>
  ({ id: `${provider}:${account}`, provider, usedPercent: null, capPercent: 100, pace: null, state: 'even', factor } as unknown as PaceRow);

describe('CLAUDE-PAYER-ZERO-UNTIL-RESET · historical dated row', () => {
  const { policy: shipped, errors } = loadMix(join(ROOT, 'graphs/policies/llm'));
  const policy = { ...shipped!, dated: [{ fromMs: null, untilMs: Date.parse('2026-12-18T09:00:00+09:00'),
    payers: { [shipped!.payers['claude-hand']!]: 0 }, why: 'historical hold' }] };
  const rows = [row('claude', 'all models', 0), row('claude', 'Fable', 1), row('openai-codex', 'default', 0.5), row('openai-codex', 'team', 1), row('agy', 'Gemini Models', 1)];

  test('the file parses', () => { expect(errors).toEqual([]); expect(shipped).not.toBeNull(); });

  test('before the reset: claude 0 under ACCEL · codex ⊕ agy untouched', () => {
    const f = payerFactors(rows, policy, 'ACCEL', Date.parse('2026-12-13T14:30:00+09:00'));
    expect(f.claude).toBe(0);
    expect(f['openai-codex']).toBe(1.2);
    expect(f.agy).toBe(1);
  });

  test('at the reset the row expires: the pace rule alone decides again', () => {
    const f = payerFactors(rows, policy, 'NORMAL', Date.parse('2026-12-18T09:00:00+09:00'));
    expect(f.claude).toBe(1);
  });
});
