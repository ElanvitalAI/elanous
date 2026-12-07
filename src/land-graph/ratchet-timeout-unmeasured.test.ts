import { describe, expect, test } from 'bun:test';
import { ratchetUnmeasuredWait, stickyRefusal, type LedgerRow } from './land-graph.js';
import { parseRatchetUnmeasuredPolicy, RATCHET_TIMEOUT_MARK, ratchetTimeoutOnly, ratchetTimeoutRow } from './red-receipt.js';

// AUTOPSY-LAND-RATCHET-PREFLIGHT (12-07 10:43:37Z · mshq load 100–128 · ~11 ratchet preflights at once): 15 heads with a same-head
// GREEN pregate got `ratchet-preflight` refusals whose first failure ran 5003–23580 ms (over bun's 5000 ms test timeout).
// 출처: ~/.elanous/land-graph/ledger.jsonl 12-07 rows of #43625 (the OSS-CLEANROOM scan = 0 hits on a clean tree of that head).
const HEAD = 'ef'.repeat(20);
// 출처: land-steward policies.yaml ratchet_unmeasured (retries 2 · backoff 15 · timeout_ms 5000 · timeout_tries 4).
const POLICY = parseRatchetUnmeasuredPolicy('ratchet_unmeasured:\n  retries: 2\n  backoff_min: 15\n  timeout_ms: 5000\n  timeout_tries: 4\n');
const TIMEOUT_WHY = 'gate refused this head: STOP preflight rc=1 · ratchet: OSS-CLEANROOM-CLAUDE-CODE-FORK gate > directory scan finds 0 case-insensitive traces · first failure: RATCHET_TEST (fail) OSS-CLEANROOM-CLAUDE-CODE-FORK gate > directory scan finds 0 case-insensitive traces [23519.00ms]';
const REAL_WHY = 'STOP preflight rc=1 · ratchet: resource-facts ratchet > no new host literal · first failure: RATCHET_TEST (fail) resource-facts ratchet > no new host literal [12.00ms]';
const GROWTH_WHY = 'STOP preflight rc=1 · ratchet: slow gate > x | src/x.ts: threshold 2 > 0 · first failure: RATCHET_TEST (fail) slow gate > x [9000.00ms]';
const T0 = Date.parse('2026-12-07T10:43:37Z');
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const row = (min: number, why: string): LedgerRow => ({ at: iso(min), mode: 'live', pr: 43625, head: HEAD, event: 'refused', cls: 'ratchet-preflight', why, ctx: 'c' } as LedgerRow);

describe('a ratchet preflight that failed only by test timeout is unmeasured', () => {
  test('raw output: every failing ratchet test timed out → timeout-only · a fast assertion or a growth row → not', () => {
    const slow = 'RATCHET_TEST (fail) OSS-CLEANROOM-CLAUDE-CODE-FORK gate > directory scan finds 0 case-insensitive traces [23519.00ms]\nSTOP preflight rc=1';
    expect(ratchetTimeoutOnly(slow, POLICY.timeoutMs)).toBe(true);
    expect(ratchetTimeoutOnly('RATCHET_TEST (fail) a > b [5003.00ms]\nRATCHET_TEST (fail) c > d timed out after 5000ms [4999.00ms]\nSTOP preflight rc=1', POLICY.timeoutMs)).toBe(true);
    expect(ratchetTimeoutOnly(`${slow}\nRATCHET_TEST (fail) resource-facts ratchet > no new host literal [12.00ms]`, POLICY.timeoutMs)).toBe(false);
    expect(ratchetTimeoutOnly(`${slow}\nRATCHET_TEST + "src/x.ts: threshold 2 > 0"`, POLICY.timeoutMs)).toBe(false);
    expect(ratchetTimeoutOnly(slow.replace('rc=1', 'rc=2'), POLICY.timeoutMs)).toBe(false);
    expect(ratchetTimeoutOnly(slow, null)).toBe(false); // policy names no timeout → off
  });

  test('ledger rows: the land-time marker · legacy first failure ≥ timeout_ms · a fast or growth failure stays a defect', () => {
    expect(ratchetTimeoutRow('ratchet-preflight', TIMEOUT_WHY, POLICY.timeoutMs)).toBe(true);
    expect(ratchetTimeoutRow('ratchet-preflight', `STOP preflight rc=1${RATCHET_TIMEOUT_MARK}`, POLICY.timeoutMs)).toBe(true);
    expect(ratchetTimeoutRow('ratchet-preflight', REAL_WHY, POLICY.timeoutMs)).toBe(false);
    expect(ratchetTimeoutRow('ratchet-preflight', GROWTH_WHY, POLICY.timeoutMs)).toBe(false);
    expect(ratchetTimeoutRow('tsc', TIMEOUT_WHY, POLICY.timeoutMs)).toBe(false);
  });

  test('the parked 12-07 heads re-judge: a timeout-only refusal does not bind · a real assertion under 5000 ms still binds', () => {
    expect(stickyRefusal([row(0, TIMEOUT_WHY)], 43625, HEAD, 'c').binding).toBeUndefined();
    expect(stickyRefusal([row(0, REAL_WHY)], 43625, HEAD, 'c').binding?.cls).toBe('ratchet-preflight');
    expect(stickyRefusal([row(0, GROWTH_WHY)], 43625, HEAD, 'c').binding?.cls).toBe('ratchet-preflight');
  });

  test('bounded: retries back off like an unmeasured preflight, and after timeout_tries the timeout binds', () => {
    const two = [row(0, TIMEOUT_WHY), row(1, TIMEOUT_WHY)];
    expect(ratchetUnmeasuredWait([row(0, TIMEOUT_WHY)], 43625, HEAD, T0 + 60_000, POLICY)).toBeNull();
    expect(ratchetUnmeasuredWait(two, 43625, HEAD, T0 + 2 * 60_000, POLICY)).toBe('ratchet preflight unmeasured 2× (not a ratchet failure) · retry in 14 min');
    expect(ratchetUnmeasuredWait(two, 43625, HEAD, T0 + 17 * 60_000, POLICY)).toBeNull();
    const four = [...two, row(17, TIMEOUT_WHY), row(33, TIMEOUT_WHY)];
    expect(stickyRefusal(four.slice(0, 3), 43625, HEAD, 'c').binding).toBeUndefined();
    expect(stickyRefusal(four, 43625, HEAD, 'c').binding?.cls).toBe('ratchet-preflight');
  });
});
