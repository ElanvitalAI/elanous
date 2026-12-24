import { describe, expect, test } from 'bun:test';
import { classifyLandExit, fixFor, ratchetUnmeasuredWait, stickyRefusal, type LedgerRow, type PrInfo } from './land-graph.js';
import { legacyRatchetUnmeasured, nextAction, parseRatchetUnmeasuredPolicy, ratchetUnmeasured, ratchetUnmeasuredReason } from './red-receipt.js';
import { selectTargets, type RepairPolicy } from '../kit/smart-merge/repair-lane.js';

// RATCHET-UNMEASURED (12-02): «STOP preflight rc=2» = the ratchet preflight never ran (host-not-allowed:gcp3 · 108 refusals of
// 80 heads in 24 h). It must not stick to the head as an author `ratchet-preflight` refusal.
const HEAD = 'ab'.repeat(20);
const UNMEASURED_OUT = [
  'OK stale-base-revert: none (merge-base 390e74672049)',
  'RATCHET_PREFLIGHT result=unmeasured reason=host-not-allowed:gcp3',
  'STOP preflight rc=2',
].join('\n');
const FAILED_OUT = 'RATCHET_TEST (fail) resource-facts ratchet > no new host literal [12.00ms]\nSTOP preflight rc=1';
const row = (at: string, o: Partial<LedgerRow>): LedgerRow => ({ at, mode: 'live', pr: 41276, head: HEAD, event: 'refused', ...o } as LedgerRow);
const T0 = Date.parse('2026-12-02T11:00:00Z');
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const pr = { number: 41276, head: HEAD, base: 'main', draft: false, state: 'OPEN', title: 't', author: 'HAND-CC-1', files: ['src/x.ts'], headRef: 'hand-cc-1/x', createdAt: '2026-12-02T00:00:00Z' } as PrInfo;

describe('ratchet preflight unmeasured is not a ratchet refusal', () => {
  test('classify: rc 6 with STOP preflight rc=2 → ratchet-unmeasured · rc=1 stays ratchet-preflight', () => {
    expect(ratchetUnmeasured(UNMEASURED_OUT)).toBe(true);
    expect(classifyLandExit(6, UNMEASURED_OUT)).toBe('ratchet-unmeasured');
    expect(classifyLandExit(6, FAILED_OUT)).toBe('ratchet-preflight');
    expect(ratchetUnmeasuredReason(UNMEASURED_OUT)).toBe('reason=host-not-allowed:gcp3');
  });

  test('the new class never binds; legacy ratchet-preflight rows of rc=2 stop binding; real rc=1 refusals still bind', () => {
    const fresh = row(iso(0), { cls: 'ratchet-unmeasured', why: 'STOP preflight rc=2', ctx: 'c' });
    expect(stickyRefusal([fresh], 41276, HEAD, 'c').binding).toBeUndefined();
    const legacy = row(iso(0), { cls: 'ratchet-preflight', why: 'gate refused this head: STOP preflight rc=2', ctx: 'c' });
    expect(legacyRatchetUnmeasured('ratchet-preflight', 'STOP preflight rc=2')).toBe(true);
    expect(stickyRefusal([legacy], 41276, HEAD, 'c').binding).toBeUndefined();
    const real = row(iso(0), { cls: 'ratchet-preflight', why: 'STOP preflight rc=1 · ratchet: x', ctx: 'c' });
    expect(stickyRefusal([real], 41276, HEAD, 'c').binding?.cls).toBe('ratchet-preflight');
  });

  test('policy: the land-steward pack value · malformed → 2 tries and no backoff', () => {
    // 출처: #42093 RATCHET-UNMEASURED fixture — a pack value is read as-is; a malformed pack falls back to the tsc retry count and no backoff.
    expect(parseRatchetUnmeasuredPolicy('ratchet_unmeasured:\n  retries: 3\n  backoff_min: 20\n')).toEqual({ retries: 3, backoffMin: 20, timeoutMs: null, timeoutTries: 3 });
    // 출처: #42093 RATCHET-UNMEASURED fallback = TSC_LAND_RETRIES (red-receipt.ts) · backoff 0.
    expect(parseRatchetUnmeasuredPolicy(': not yaml [')).toEqual({ retries: 2, backoffMin: 0, timeoutMs: null, timeoutTries: 2 });
  });

  test('two tries retry at once, then the head waits 15 min between tries (wait, not refuse)', () => {
    const one = [row(iso(0), { cls: 'ratchet-unmeasured', why: 'STOP preflight rc=2' })];
    expect(ratchetUnmeasuredWait(one, 41276, HEAD, T0 + 60_000)).toBeNull();
    const two = [...one, row(iso(1), { cls: 'ratchet-preflight', why: 'STOP preflight rc=2' })];
    expect(ratchetUnmeasuredWait(two, 41276, HEAD, T0 + 2 * 60_000)).toBe('ratchet preflight unmeasured 2× (not a ratchet failure) · retry in 14 min');
    expect(ratchetUnmeasuredWait(two, 41276, HEAD, T0 + 17 * 60_000)).toBeNull();
    expect(ratchetUnmeasuredWait(two, 41276, 'cd'.repeat(20), T0 + 2 * 60_000)).toBeNull();
  });

  test('owner = GUARDIAN (no author fix) · next action = the land graph retries', () => {
    expect(fixFor('ratchet-unmeasured', pr).to).toBe('GUARDIAN');
    expect(nextAction('ratchet-unmeasured', pr, { landingOwner: 'OP' })).toEqual({ owner: 'land-graph', action: 'retry next tick' });
  });

  test('repair lane: an unmeasured preflight does not exclude the head (a main merge may still help it)', () => {
    // 출처: #42093 repair-lane fixture (any head behind main is a target).
    const policy = { windowH: 24, refusalsMin: 1, refusalsMinByClass: {}, staleBehind: 1, maxFailures: 3 } as unknown as RepairPolicy;
    const base = { prs: [{ number: 41276, head: HEAD, branch: 'hand-cc-1/x', base: 'main' }], triage: [], repairRows: [], behind: () => 5, policy, nowMs: T0 + 5 * 60_000 } as const;
    const unmeasured = selectTargets({ ...base, landRows: [{ at: iso(0), pr: 41276, head: HEAD, event: 'refused', cls: 'ratchet-preflight', why: 'STOP preflight rc=2' }] } as never);
    const failed = selectTargets({ ...base, landRows: [{ at: iso(0), pr: 41276, head: HEAD, event: 'refused', cls: 'ratchet-preflight', why: 'STOP preflight rc=1' }] } as never);
    expect(unmeasured.targets.map(t => t.pr)).toEqual([41276]);
    expect(failed.targets.map(t => t.pr)).toEqual([]);
  });
});

test('suite SIGTERM without failures is unmeasured; a measured failure is not', () => {
  const timeout = 'RATCHET_TEST error: script "test:deterministic" was terminated by signal SIGTERM (Polite quit request)\nSTOP preflight rc=1';
  expect(classifyLandExit(6, timeout)).toBe('ratchet-unmeasured');
  expect(classifyLandExit(6, `RATCHET_TEST (fail) test > assertion [10ms]\n${timeout}`)).toBe('ratchet-preflight');
  expect(classifyLandExit(6, 'STOP preflight rc=1\nexitCode=124')).toBe('ratchet-unmeasured');
  expect(classifyLandExit(6, 'STOP preflight rc=1')).toBe('ratchet-preflight');
});
