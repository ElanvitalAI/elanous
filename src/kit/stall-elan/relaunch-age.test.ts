import { expect, test } from 'bun:test';
import { ageHandTui, checkMigrateMinInterval, parseEtimeMs } from './relaunch-age.js';

const T0 = Date.parse('2026-12-13T11:00:00+09:00');
const min = (m: number) => m * 60_000;

test('parseEtimeMs parses [[dd-]hh:]mm:ss and returns null on invalid input', () => {
  expect(parseEtimeMs('4-19:00:00')).toBe((4 * 24 + 19) * 3_600_000);
  expect(parseEtimeMs('01:02:03')).toBe((1 * 3600 + 2 * 60 + 3) * 1_000);
  expect(parseEtimeMs('05:30')).toBe((5 * 60 + 30) * 1_000);
  expect(parseEtimeMs('')).toBeNull();
  expect(parseEtimeMs('unknown')).toBeNull();
  expect(parseEtimeMs(null)).toBeNull();
});

test('ageHandTui ages from last seat-control-relaunch event even when ps etime is 4d19h', () => {
  const verdict = ageHandTui({
    seat: 'HAND-02',
    sessionId: 'sess-02',
    pid: 4242,
    etime: '4-19:00:00',
    relaunchEvents: [
      { seat: 'HAND-02', pid: 4242, outcome: 'success', atMs: T0 - min(180) },
      { seat: 'HAND-02', pid: 4242, outcome: 'success', atMs: T0 - min(10) },
    ],
    nowMs: T0,
    policyMaxAgeMin: 30,
  });
  expect(verdict.ageSource).toBe('seat-control-relaunch');
  expect(verdict.effectiveAgeMs).toBe(min(10));
  expect(verdict.staleByAge).toBe(false);
  expect(verdict.freshRelaunch).toBe(true);
});

test('ageHandTui never treats unknown or missing age as 0 or stale', () => {
  const verdict = ageHandTui({
    seat: 'HAND-04',
    etime: 'not-a-time',
    relaunchEvents: [],
    nowMs: T0,
    policyMaxAgeMin: 30,
  });
  expect(verdict.ageSource).toBe('unknown');
  expect(verdict.effectiveAgeMs).toBeNull();
  expect(verdict.staleByAge).toBe(false);
  expect(verdict.freshRelaunch).toBe(false);
});

test('checkMigrateMinInterval enforces min-interval boundary and allows once expired', () => {
  const intervalMin = 60; // 출처: graphs/loop-agents/run-doctor/policies.yaml migrate_min_interval_min
  expect(checkMigrateMinInterval({ lastMigrateAtMs: null, nowMs: T0, minIntervalMin: intervalMin }).allowed).toBe(true);
  expect(checkMigrateMinInterval({ lastMigrateAtMs: T0 - min(32), nowMs: T0, minIntervalMin: intervalMin })).toEqual({
    allowed: false,
    remainingMs: min(28),
    reason: 'min-interval',
  });
  expect(checkMigrateMinInterval({ lastMigrateAtMs: T0 - min(60), nowMs: T0, minIntervalMin: intervalMin }).allowed).toBe(true);
});

test('only a successful restart of the identified hand resets its age', () => {
  const input = { seat: 'HAND-02', sessionId: 'current', pid: 42, etimeMs: min(180), nowMs: T0, policyMaxAgeMin: 30 };
  for (const event of [
    { seat: 'HAND-02', sessionId: 'current', outcome: 'failed' },
    { seat: 'HAND-02', sessionId: 'other', pid: 42, outcome: 'success' },
    { seat: 'HAND-02' },
    { seat: 'HAND-02', sessionId: 'current', outcome: 'starting' },
  ]) {
    const result = ageHandTui({ ...input, relaunchEvents: [{ ...event, atMs: T0 - min(1) }] });
    expect(result.ageSource).toBe('ps-etime');
    expect(result.effectiveAgeMs).toBe(min(180));
    expect(result.staleByAge).toBe(true);
  }
  const success = ageHandTui({ ...input, relaunchEvents: [{ seat: 'HAND-02', sessionId: 'current', outcome: 'success', atMs: T0 - min(1) }] });
  expect(success.freshRelaunch).toBe(true);
});
