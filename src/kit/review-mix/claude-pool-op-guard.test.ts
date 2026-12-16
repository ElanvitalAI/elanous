// REVIEW-CLAUDE-DEFAULT-1217 (대표 12-17 01:2x «리뷰 Claude ACP 직접 빠르게 복구»): the review pool's default account is the Claude OP
// seat's own login — the review path keeps the hands' five_hour hold and is fail-closed on an account with no sample at all.
import { describe, expect, it } from 'bun:test';
import { pickClaudeAccount, type ClaudeAccountState } from './index.js';

const NOW = Date.UTC(2026, 11, 16, 16, 40);
const HOUR = 3_600_000;
const fuel = { stopAt: 0.8, neverOverage: true, fiveHourHold: 0.9 };
const acct = (account: string, sample: ClaudeAccountState['sample']): ClaudeAccountState => ({ account, home: `/h/.claude-${account}`, loggedIn: true, sample, resetHint: null });
const sample = (account: string, seven: number, five?: number): NonNullable<ClaudeAccountState['sample']> => ({
  account, at: NOW - 60_000, status: 'allowed', overage: false,
  windows: { seven_day: { used: seven, resetsAt: NOW + 48 * HOUR, status: 'allowed' }, ...(five === undefined ? {} : { five_hour: { used: five, resetsAt: NOW + 2 * HOUR, status: 'allowed' } }) },
});

describe('REVIEW-CLAUDE-DEFAULT-1217 · Claude review pool guards the OP seat', () => {
  it('five_hour used ≥ five_hour_hold → skipped (the next account reviews)', () => {
    const got = pickClaudeAccount({ accounts: [acct('default', sample('default', 0.25, 0.92)), acct('third', sample('third', 0.3, 0.1))], fuel, maxAgeMin: 15, now: NOW }); // 출처: #47055 review.yaml adaptive / scene value
    expect(got.account).toBe('third');
    expect(got.looked.find((l) => l.account === 'default')?.verdict).toBe('five_hour 92% ≥ 90% — skipped');
    // under the hold it reviews
    expect(pickClaudeAccount({ accounts: [acct('default', sample('default', 0.25, 0.5))], fuel, maxAgeMin: 15, now: NOW }).account).toBe('default'); // 출처: #47055 review.yaml adaptive / scene value
  });
  it('no sample at all → skipped (fail-closed) · the whole pool unmeasured → no account', () => {
    const got = pickClaudeAccount({ accounts: [acct('default', null)], fuel, maxAgeMin: 15, now: NOW }); // 출처: #47055 review.yaml adaptive / scene value
    expect(got.account).toBeNull();
    expect(got.looked[0]?.verdict).toBe('no sample — skipped (fail-closed)');
    // a stale sample still reviews (its live windows bind) — only «never measured» is closed
    const stale = { ...sample('default', 0.25), at: NOW - 3 * HOUR };
    expect(pickClaudeAccount({ accounts: [acct('default', stale)], fuel, maxAgeMin: 15, now: NOW }).looked[0]?.verdict).toBe('ok (no fresh sample) — chosen'); // 출처: #47055 review.yaml adaptive / scene value
  });
});
