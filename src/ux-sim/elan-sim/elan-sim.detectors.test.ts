import { describe, expect, test } from 'bun:test';
import { detectDeadlock, detectPingpong, detectRunaway, detectSilence } from './detectors.js';
import { loadElanSimPolicy, parseElanSimPolicy } from './policy.js';

const policy = loadElanSimPolicy();
const det = policy.detectors;

describe('ELAN-SIM-M0 · federation detectors (pure · thresholds from graphs/policies/elan-sim.yaml)', () => {
  test('the shipped policy numbers', () => {
    expect(policy.detectors.pingpong.minRoundTrips).toBe(3);
    expect(policy.detectors.silence.windowTicks).toBe(3);
    expect(policy.detectors.runaway.maxActionsPerTick).toBe(40);
    expect(() => parseElanSimPolicy('schema: 1\n')).toThrow('scenes.root');
  });
  test('pingpong: 2 round trips → none · 3 → one alarm · a late third actor never erases it · A→C / B→C alternating is no A↔B', () => {
    const rows = (n: number) => Array.from({ length: n * 2 }, (_, i) => ({ t: i + 1, from: i % 2 ? 'B' : 'A', to: i % 2 ? 'A' : 'B', verb: i % 2 ? 'unhold' : 'hold', subject: 'CELL-1' }));
    expect(detectPingpong(rows(2), det.pingpong)).toEqual([]);
    expect(detectPingpong(rows(3), det.pingpong).map(a => [a.t, a.subject, a.actors.join(',')])).toEqual([[6, 'CELL-1', 'A,B']]);
    expect(detectPingpong([...rows(3), { t: 7, from: 'C', to: 'A', verb: 'hold', subject: 'CELL-1' }], det.pingpong).map(a => [a.t, a.actors.join(',')])).toEqual([[6, 'A,B']]);
    const viaC = Array.from({ length: 6 }, (_, i) => ({ t: i + 1, from: i % 2 ? 'B' : 'A', to: 'C', verb: 'hold', subject: 'CELL-2' }));
    expect(detectPingpong(viaC, det.pingpong)).toEqual([]);
  });
  test('silence: a breach run broken by one action restarts the count · unknown KPI never counts', () => {
    const t = (n: number, breached: boolean | null, actions: number) => ({ t: n, owner: 'BRD', breached, actions });
    expect(detectSilence([t(1, true, 0), t(2, true, 0), t(3, true, 1), t(4, true, 0), t(5, null, 0), t(6, true, 0)], det.silence)).toEqual([]);
    expect(detectSilence([t(1, true, 0), t(2, true, 0), t(3, true, 0), t(4, true, 0)], det.silence).map(a => a.t)).toEqual([3]);
  });
  test('runaway: 41 rows of one actor in one tick → alarm · 40 → none', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ t: 2, from: 'DSP', to: 'HAND-01', verb: 'mail', subject: `m${i}` }));
    expect(detectRunaway(rows(40), [], det.runaway)).toEqual([]);
    expect(detectRunaway(rows(41), [], det.runaway).map(a => [a.t, a.actors[0]])).toEqual([[2, 'DSP']]);
  });
  test('deadlock: A waits B · B waits A → alarm at the closing row · a release before the cycle → none', () => {
    const w = (t: number, from: string, to: string, verb = 'wait') => ({ t, from, to, verb, subject: 'LAND-1' });
    expect(detectDeadlock([w(1, 'TRAIN-MANAGER', 'JUD'), w(2, 'JUD', 'TRAIN-MANAGER')], det.deadlock).map(a => [a.t, a.actors.join(',')])).toEqual([[2, 'JUD,TRAIN-MANAGER']]);
    expect(detectDeadlock([w(1, 'TRAIN-MANAGER', 'JUD'), w(2, 'TRAIN-MANAGER', 'JUD', 'release'), w(3, 'JUD', 'TRAIN-MANAGER')], det.deadlock)).toEqual([]);
  });
});
