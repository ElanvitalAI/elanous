import { describe, expect, test } from 'bun:test';
import { currentVerdicts } from './current-verdicts.js';
import type { VerdictRow } from './calibrate.js';
import { renderShow, showReport, type PhasePolicy } from './index.js';
import { livePhasePolicy, measuredOf } from './live.js';

const NOW = Date.parse('2026-12-22T02:18:00Z');
const aMinute = 60_000;
const policy = { calibration: { effectWindowMin: 60, measuredRows: 6 } } as unknown as PhasePolicy;
const row = (at: string, lands: number): VerdictRow => ({ at, verdict: 'pregate-blind', lands, greens: 0 });
// the recorded 12-22 case: the last row of the retired writer against 90 commits in the last hour of main
const DEAD = row('2026-12-18T21:40:26.049Z', 2);
const hour = Array.from({ length: 90 }, (_, i) => NOW - 1 - i * 30_000);

describe('sense guard: lands/h is this hour or unknown', () => {
  test('a dead ledger row never reads as now — main first-parent does', () => {
    const v = currentVerdicts({ ledger: [DEAD], commits: () => [...hour, NOW - 61 * aMinute], greens: () => 4 }, policy, NOW);
    expect(v).toHaveLength(6);
    expect(v.at(-1)).toMatchObject({ at: '2026-12-22T02:18:00.000Z', lands: 90, greens: 4, verdict: 'measured' });
    expect(v.at(-2)).toMatchObject({ lands: 1, greens: null });
    expect(v.at(0)).toMatchObject({ lands: 0 });
  });
  test('a fresh ledger is kept as is', () => {
    const fresh = row('2026-12-22T01:18:00.000Z', 31);
    expect(currentVerdicts({ ledger: [fresh], commits: () => hour, greens: () => 4 }, policy, NOW)).toEqual([fresh]);
  });
  test('no source answers = no rows · git silent = lands unknown, never the old 2', () => {
    expect(currentVerdicts({ ledger: [DEAD], commits: () => null, greens: () => null }, policy, NOW)).toEqual([]);
    expect(currentVerdicts({ ledger: [DEAD], commits: () => null, greens: () => 0 }, policy, NOW).at(-1)).toMatchObject({ lands: null, greens: 0 });
  });
  test('the phase line prints the date, the age and the source', () => {
    const live = livePhasePolicy();
    const active = { phase: 'ACCEL', targets: { landsPerHour: 50, greensPerHour: 20 }, budgets: {}, until: null, by: 'OP', why: '', desiredId: 'd', fast: true, knobs: {}, toExpire: null };
    const old = renderShow(showReport([], [], {}, active, measuredOf([DEAD]), live, NOW), NOW);
    expect(old).toContain('2026-12-18 21:40Z · 4598분 전');
    const v = currentVerdicts({ ledger: [DEAD], commits: () => hour, greens: () => null }, policy, NOW);
    expect(renderShow(showReport([], [], {}, active, measuredOf(v), live, NOW), NOW)).toContain('2026-12-22 02:18Z · 0분 전 · git main first-parent · judge tick): 착지/h 90/50');
  });
});
