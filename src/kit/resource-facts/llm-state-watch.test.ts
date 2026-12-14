// GUARDIAN-STATE-STALE-CREDITS — the llm-state stall watch: age verdict · one incident (owner RUN-DOCTOR · P0) from two
// detectors · resolved by the pulse at the first fresh state. Literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo, type IncidentNotice } from '../incident/index.js';
import { judgeStateAge, liveStateWatchIo, readHqGuardianState, watchStateAge } from './llm-state-watch.js';

const T0 = Date.parse('2026-12-02T06:30:00Z');
const packAge = 45; // llm/accounts.yaml levels.state_max_age_min
const min = (m: number) => m * 60_000;
function io(): IncidentIo & { sent: IncidentNotice[] } {
  const { policy } = loadIncidentPolicy();
  const sent: IncidentNotice[] = [];
  return { stateRoot: mkdtempSync(join(tmpdir(), 'llm-state-watch-')), policy: policy!, notify: n => { sent.push(n); }, sent };
}

describe('judgeStateAge', () => {
  test('12-02: a state written at 01:34:51Z read at 06:30Z is 295 min old → stale over 45', () => {
    expect(judgeStateAge('2026-12-02T01:34:51.831Z', packAge, T0)).toEqual({ stale: true, ageMin: 295, maxMin: packAge, at: '2026-12-02T01:34:51.831Z' });
  });
  test('fresh inside the limit · exactly at the limit is fresh', () => {
    expect(judgeStateAge(new Date(T0 - min(10)).toISOString(), 45, T0).stale).toBe(false);
    expect(judgeStateAge(new Date(T0 - min(45)).toISOString(), 45, T0).stale).toBe(false);
    expect(judgeStateAge(new Date(T0 - min(46)).toISOString(), 45, T0).stale).toBe(true);
  });
  test('no state at all is not a stall · an unparsable time is stale (unknown age)', () => {
    expect(judgeStateAge(null, packAge, T0)).toEqual({ stale: false, ageMin: null, maxMin: packAge, at: null });
    expect(judgeStateAge('not-a-time', packAge, T0)).toEqual({ stale: true, ageMin: null, maxMin: packAge, at: 'not-a-time' });
  });
});

describe('watchStateAge — one incident, two detectors, resolved when fresh', () => {
  test('pulse raises · consumer merges · consumer never resolves · pulse resolves at the first fresh state', () => {
    const w = io();
    const stale = judgeStateAge('2026-12-02T01:34:51.831Z', 45, T0);
    expect(watchStateAge(w, stale, { by: 'GUARDIAN', cause: 'guardian policy fuel_pace_min_window_min unavailable', resolveOnFresh: true, now: new Date(T0) })).toBe('raised');
    expect(watchStateAge(w, stale, { by: 'LLM-DECIDE', resolveOnFresh: false, now: new Date(T0 + min(1)) })).toBe('merged');
    const [i] = readIncidents(w);
    expect([i!.key, i!.owner, i!.meta.severity, i!.meta.detectors, i!.meta.count]).toEqual(['guardian-llm-state-stale', 'RUN-DOCTOR', 'P0', ['GUARDIAN', 'LLM-DECIDE'], 2]);
    expect(w.sent.length).toBe(1);
    expect(w.sent[0]!.to).toBe('RUN-DOCTOR');
    expect(w.sent[0]!.body).toContain('295분째 갱신되지 않음');
    expect(w.sent[0]!.body).toContain('fuel_pace_min_window_min');
    const fresh = judgeStateAge(new Date(T0 + min(2)).toISOString(), 45, T0 + min(3));
    expect(watchStateAge(w, fresh, { by: 'LLM-DECIDE', resolveOnFresh: false, now: new Date(T0 + min(3)) })).toBe('fresh');
    expect(readIncidents(w)[0]!.state).not.toBe('resolved');
    expect(watchStateAge(w, fresh, { by: 'GUARDIAN', resolveOnFresh: true, now: new Date(T0 + min(3)) })).toBe('resolved');
    expect(readIncidents(w)[0]!.state).toBe('resolved');
    expect(watchStateAge(w, fresh, { by: 'GUARDIAN', resolveOnFresh: true, now: new Date(T0 + min(4)) })).toBe('fresh');
  });
  test('no incident port → no-io (the KPI and the log row still carry the stall) · a test runner never gets the live port', () => {
    expect(watchStateAge(null, judgeStateAge('2026-12-02T01:34:51.831Z', 45, T0), { by: 'GUARDIAN', resolveOnFresh: true, now: new Date(T0) })).toBe('no-io');
    expect(liveStateWatchIo(mkdtempSync(join(tmpdir(), 'llm-state-watch-live-')), 'GUARDIAN')).toBeNull();
  });
});

test('HQ with no guardian sample is distinct from an invalid snapshot or a failed read', () => {
  expect(readHqGuardianState('fake-eln', () => null)).toEqual({ state: null, warning: null });
  for (const read of [() => ({ event: 'llm-state', levels: null }), () => { throw new Error('offline'); }]) {
    expect(readHqGuardianState('fake-eln', read)).toEqual({
      state: null, warning: 'HQ guardian state unavailable — unknown: subscription first, guardian phase not applied',
    });
  }
});
