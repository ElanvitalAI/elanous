import { describe, expect, test } from 'bun:test';
import {
  codexAccountThresholdPercent,
  decideCodexRotation,
  type RotationCandidate,
} from './codex-account-rotation.js';

const cand = (name: string, usedPercent: number | undefined, reached?: boolean): RotationCandidate => ({
  name,
  storeKey: `openai-codex:${name}`,
  home: `/h/${name}`,
  reached,
  ...(usedPercent === undefined ? {} : { usedPercent }),
});

describe('CODEX-ACCOUNT-EXCLUDE-DEFAULT — exclude accounts outside accountOrder and honor per-account threshold 0', () => {
  test('never rotates to default when accountOrder omits default, even if all ordered accounts are exhausted', () => {
    const decision = decideCodexRotation({
      current: { name: 'acct-a', storeKey: 'openai-codex:acct-a', home: '/h/acct-a', source: 'default' },
      explicit: false,
      enabled: true,
      currentReached: true,
      currentUsedPercent: 100,
      resetCreditAvailability: 'unavailable',
      accountOrder: ['acct-a', 'acct-b'],
      candidates: [
        cand('acct-b', 100, true),
        cand('default', 10, false),
      ],
    });
    expect(decision.reason).toBe('no-candidate');
    expect(decision.to).toBeUndefined();
  });

  test('rotates away from current default when default is omitted from accountOrder', () => {
    const decision = decideCodexRotation({
      current: { name: 'default', storeKey: 'openai-codex', home: '/h/default', source: 'default' },
      explicit: false,
      enabled: true,
      currentReached: false,
      currentUsedPercent: 5,
      resetCreditAvailability: 'unavailable',
      accountOrder: ['acct-a', 'acct-b'],
      candidates: [
        cand('acct-b', 20, false),
        cand('acct-a', 30, false),
      ],
    });
    expect(decision.reason).toBe('rotated');
    expect(decision.to?.name).toBe('acct-a');
  });

  test('per-account threshold 0 excludes account regardless of low or unknown usage', () => {
    expect(codexAccountThresholdPercent('default', { thresholdPercent: 85, thresholdPercentByAccount: { default: 0 } })).toBe(0);

    const lowUsage = decideCodexRotation({
      current: { name: 'acct-a', storeKey: 'openai-codex:acct-a', home: '/h/acct-a', source: 'default' },
      explicit: false,
      enabled: true,
      currentReached: true,
      currentUsedPercent: 100,
      resetCreditAvailability: 'unavailable',
      thresholdPercentByAccount: { default: 0 },
      candidates: [cand('default', 0, false)],
    });
    expect(lowUsage.reason).toBe('no-candidate');
    expect(lowUsage.to).toBeUndefined();

    const unknownUsage = decideCodexRotation({
      current: { name: 'acct-a', storeKey: 'openai-codex:acct-a', home: '/h/acct-a', source: 'default' },
      explicit: false,
      enabled: true,
      currentReached: true,
      currentUsedPercent: 100,
      resetCreditAvailability: 'unavailable',
      thresholdPercentByAccount: { default: 0 },
      candidates: [cand('default', undefined, undefined)],
    });
    expect(unknownUsage.reason).toBe('no-candidate');
    expect(unknownUsage.to).toBeUndefined();
  });

  test('never falls back to excluded default for prepaid credits or reset credits', () => {
    const fromAllowed = decideCodexRotation({
      current: { name: 'acct-a', storeKey: 'openai-codex:acct-a', home: '/h/acct-a', source: 'default' },
      explicit: false,
      enabled: true,
      currentReached: true,
      currentUsedPercent: 100,
      resetCreditAvailability: 'unavailable',
      creditsAllowed: true,
      creditReserve: 100,
      currentCreditBalance: 0,
      currentHasCredits: false,
      accountOrder: ['acct-a', 'acct-b'],
      thresholdPercentByAccount: { default: 0 },
      candidates: [
        {
          name: 'default',
          storeKey: 'openai-codex',
          home: '/h/default',
          reached: true,
          usedPercent: 100,
          creditBalance: 50_000,
          hasCredits: true,
          resetCreditAvailability: 'available',
        },
      ],
    });
    expect(fromAllowed.reason).toBe('no-candidate');
    expect(fromAllowed.to).toBeUndefined();

    const fromExcludedDefault = decideCodexRotation({
      current: { name: 'default', storeKey: 'openai-codex', home: '/h/default', source: 'default' },
      explicit: false,
      enabled: true,
      currentReached: true,
      currentUsedPercent: 100,
      resetCreditAvailability: 'available',
      creditsAllowed: true,
      currentCreditBalance: 50_000,
      currentHasCredits: true,
      accountOrder: ['acct-a', 'acct-b'],
      thresholdPercentByAccount: { default: 0 },
      candidates: [],
    });
    expect(fromExcludedDefault.reason).toBe('no-candidate');
    expect(fromExcludedDefault.to).toBeUndefined();
  });
});
