import { describe, expect, test } from 'bun:test';
import { brokerProvider, brokerSkipLine, type ProviderUsageFact } from './index.js';

const NOW = 1_000_000;
const fact = (provider: string, over: Partial<ProviderUsageFact> = {}): ProviderUsageFact => ({
  provider, credential: true, usedPct: 10, capPct: 95, ...over, // 출처: #38601 broker fixture — a provider under its cap (codex cap 95 as in repair-cycle.ts:172).
});

describe('brokerProvider — one broker for every TA round', () => {
  test('TA2 :25 shape — recovery with codex at 100 % and grok at 96 % is blocked with a reason, not launched', () => {
    const decision = brokerProvider({
      round: 'recovery',
      allowed: ['openai-codex', 'grok'],
      facts: [fact('openai-codex', { usedPct: 100 }), fact('grok', { usedPct: 96 }), fact('openrouter')],
      now: NOW,
    });
    expect(decision).toEqual({
      kind: 'none',
      reason: 'no-usable-provider:recovery',
      skipped: [
        { provider: 'openrouter', why: 'not-allowed' },
        { provider: 'openai-codex', why: 'quota-threshold' },
        { provider: 'grok', why: 'quota-threshold' },
      ],
    });
  });

  test('the same round with openrouter allowed moves on to it', () => {
    const decision = brokerProvider({
      round: 'recovery',
      allowed: ['openai-codex', 'grok', 'openrouter'],
      facts: [fact('openai-codex', { usedPct: 100 }), fact('grok', { usedPct: 96 }), fact('openrouter')],
      now: NOW,
    });
    expect(decision.kind).toBe('use');
    expect(decision.kind === 'use' && decision.provider).toBe('openrouter');
  });

  test('allowed order is the preference; the first usable wins', () => {
    expect(brokerProvider({ round: 'implement', allowed: ['grok', 'openai-codex'], facts: [fact('openai-codex'), fact('grok')], now: NOW }))
      .toEqual({ kind: 'use', provider: 'grok', skipped: [] });
  });

  test('no credential · credits-forbidden · no fact are each skipped with their own reason', () => {
    const decision = brokerProvider({
      round: 'review',
      allowed: ['a', 'b', 'c', 'd'],
      facts: [fact('a', { credential: false }), fact('b', { creditsForbidden: true }), fact('d')],
      now: NOW,
    });
    expect(decision).toEqual({
      kind: 'use',
      provider: 'd',
      skipped: [{ provider: 'a', why: 'no-credential' }, { provider: 'b', why: 'credits-forbidden' }, { provider: 'c', why: 'no-fact' }],
    });
  });

  test('unmeasured use is skipped by default and usable when the round says so (rework today)', () => {
    const facts = [fact('grok', { usedPct: null })];
    expect(brokerProvider({ round: 'review', allowed: ['grok'], facts, now: NOW }))
      .toEqual({ kind: 'none', reason: 'no-usable-provider:review', skipped: [{ provider: 'grok', why: 'quota-unmeasured' }] });
    expect(brokerProvider({ round: 'rework', allowed: ['grok'], facts, now: NOW, unmeasured: 'usable' }))
      .toEqual({ kind: 'use', provider: 'grok', skipped: [] });
  });

  test('every allowed provider only rate-limited → wait-reset at the earliest end; a past limit is usable', () => {
    expect(brokerProvider({
      round: 'repair', allowed: ['a', 'b'],
      facts: [fact('a', { limitedUntil: NOW + 60_000 }), fact('b', { limitedUntil: NOW + 30_000 })], now: NOW,
    })).toEqual({
      kind: 'wait-reset', at: NOW + 30_000,
      skipped: [{ provider: 'a', why: 'rate-limited', until: NOW + 60_000 }, { provider: 'b', why: 'rate-limited', until: NOW + 30_000 }],
    });
    expect(brokerProvider({ round: 'repair', allowed: ['a'], facts: [fact('a', { limitedUntil: NOW - 1 })], now: NOW }).kind).toBe('use');
  });

  test('one rate-limited and one over quota is not a wait — it is none', () => {
    expect(brokerProvider({
      round: 'implement', allowed: ['a', 'b'], facts: [fact('a', { limitedUntil: NOW + 1 }), fact('b', { usedPct: 99 })], now: NOW,
    }).kind).toBe('none');
  });

  test('an empty allowed list is none for that round', () => {
    expect(brokerProvider({ round: 'review', allowed: [], facts: [], now: NOW }))
      .toEqual({ kind: 'none', reason: 'no-usable-provider:review', skipped: [] });
  });
});

describe('brokerSkipLine', () => {
  test('one readable line for the blocked card', () => {
    expect(brokerSkipLine('recovery', [{ provider: 'openai-codex', why: 'quota-threshold' }, { provider: 'openrouter', why: 'not-allowed' }]))
      .toBe('recovery: openai-codex=quota-threshold openrouter=not-allowed');
    expect(brokerSkipLine('review', [])).toBe('review: none-skipped');
  });
});
