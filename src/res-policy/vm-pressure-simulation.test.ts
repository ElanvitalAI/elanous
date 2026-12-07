import { describe, expect, test } from 'bun:test';
import { boardLine, emptyState, tick, type Input } from './vm-pressure-simulation.js';
const base: Input = { nowMs: 0, pregateWaitMinutes: 15, landingQueue: 0, idleHands: 0, freeGateSlots: 1, hostPriority: ['aws1', 'aws2', 'gcp1'], stopped: ['aws1', 'aws2', 'gcp1'], approvedDailyCapUsd: 10, spentTodayUsd: 0, hourlyUsd: { aws1: 1, aws2: 1, gcp1: 1 } };
describe('VM pressure simulation (virtual time; no cloud actuator)', () => {
  test('start once, report, and stop once after thirty clear minutes', () => {
    let state = tick(emptyState(), base);
    expect(state.ledger.map(x => [x.action, x.host])).toEqual([['start', 'aws1']]);
    expect(boardLine(state)).toContain('aws1 · pregate wait 15 min · $1.00/h');
    state = tick(state, { ...base, nowMs: 120_000 });
    expect(state.ledger).toHaveLength(1);
    state = tick(state, { ...base, nowMs: 180_000, pregateWaitMinutes: 0 });
    state = tick(state, { ...base, nowMs: 1_979_999, pregateWaitMinutes: 0 });
    expect(state.ledger).toHaveLength(1);
    state = tick(state, { ...base, nowMs: 1_980_000, pregateWaitMinutes: 0 });
    state = tick(state, { ...base, nowMs: 2_000_000, pregateWaitMinutes: 0 });
    expect(state.ledger.map(x => x.action)).toEqual(['start', 'stop']);
    expect(boardLine(state)).toContain('stopped');
  });
  test('priority and fail closed on missing or exceeded approval', () => {
    expect(tick(emptyState(), { ...base, stopped: ['gcp1', 'aws2'] }).running?.host).toBe('aws2');
    expect(tick(emptyState(), { ...base, stopped: ['gcp1'] }).running?.host).toBe('gcp1');
    for (const input of [{ ...base, approvedDailyCapUsd: undefined }, { ...base, spentTodayUsd: 9 }, { ...base, spentTodayUsd: NaN }]) {
      const s = tick(emptyState(), input);
      expect(s.ledger).toEqual([]);
      expect(s.handoff).toContain('RES');
    }
  });
  test('pressure recurrence resets clear timer', () => {
    let s = tick(emptyState(), base);
    s = tick(s, { ...base, nowMs: 1000, pregateWaitMinutes: 0 });
    s = tick(s, { ...base, nowMs: 100_000 });
    s = tick(s, { ...base, nowMs: 1_900_000, pregateWaitMinutes: 0 });
    expect(s.ledger).toHaveLength(1);
  });
});
