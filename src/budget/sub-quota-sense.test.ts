import { describe, expect, test } from 'bun:test';
import { createQuotaLedger } from './sub-quota-sense.js';

const key = { account: 'acct-a', pool: 'codex', window: 'weekly' };
const now = 1_700_000_000_000;

describe('SUB-QUOTA-SENSE-1 quota ledger', () => {
  test('keeps remaining percent, reset, observation time, and ACP tokens on one key', () => {
    const ledger = createQuotaLedger(() => now + 1);
    ledger.recordObservation({
      ...key,
      remainingPercent: 42,
      resetAtMs: now + 60_000,
      observedAtMs: now,
      acpTokenUsage: 120,
    });
    ledger.recordAcpTokenUsage(key, 30, now);

    expect(ledger.read(key)).toEqual({
      ...key,
      kind: 'observed',
      remainingPercent: 42,
      resetAtMs: now + 60_000,
      observedAtMs: now,
      acpTokenUsage: 150,
    });
  });

  test('keeps an observed zero distinct from another window', () => {
    const ledger = createQuotaLedger(() => now + 1);
    ledger.recordObservation({
      ...key,
      remainingPercent: 0,
      resetAtMs: now + 60_000,
      observedAtMs: now,
      acpTokenUsage: 0,
    });
    const other = { ...key, window: 'hourly' };
    ledger.recordObservation({
      ...other,
      remainingPercent: 100,
      resetAtMs: now + 3_600_000,
      observedAtMs: now,
      acpTokenUsage: 4,
    });

    expect(ledger.read(key)).toMatchObject({ kind: 'observed', remainingPercent: 0 });
    expect(ledger.read(other)).toMatchObject({ kind: 'observed', remainingPercent: 100, acpTokenUsage: 4 });
  });

  test('records a failed query without a remaining percentage', () => {
    const ledger = createQuotaLedger(() => now + 1);
    ledger.recordQueryFailure({ ...key, observedAtMs: now, reason: 'timeout' });

    const entry = ledger.read(key);
    expect(entry).toEqual({ ...key, kind: 'query-failed', observedAtMs: now, reason: 'timeout' });
    expect(entry).not.toHaveProperty('remainingPercent');
  });
});
