// STAGE-SLOTS-BY-PRESSURE — the policy reader, the shared sustained fold, the lane and the cap plan (literal expectations).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { hostRoom, landSlotsFrom, parseStageSlotsPolicy, planRemoteLane, planStageCap, ratchetOrder, stageSignals, sustainedOver, waitP50, type LaneHost } from './index.js';

const root = join(import.meta.dir, '../../..');
const doc = () => parse(readFileSync(join(root, 'graphs/policies/stage-slots.yaml'), 'utf8')) as Record<string, Record<string, Record<string, unknown>>>;
const M = 60_000; // one minute in ms (test clock unit)
const T = Date.UTC(2026, 10, 29, 12, 0);

describe('policy (graphs/policies/stage-slots.yaml)', () => {
  test('the live file: land wired with the YAML numbers · review/release/impl/test «미배선»', () => {
    const p = parseStageSlotsPolicy(doc());
    expect(Object.keys(p.stages)).toEqual(['review', 'land', 'release', 'impl', 'test']);
    expect([p.stages.review, p.stages.release, p.stages.impl, p.stages.test]).toEqual([null, null, null, null]);
    const l = p.stages.land!;
    expect([l.start, l.floor, l.ceiling, l.waitPerSlotUp, l.sustainMin, l.stepUp, l.conflictRateDown, l.conflictWindowMin, l.conflictMinAttempts, l.stepDown, l.cooldownMin, l.signalMaxAgeMin, l.ghMinShareLeft])
      .toEqual([4, 1, 12, 2, 10, 2, 0.3, 30, 3, 2, 10, 12, 0.2]);
    expect(l.conflictClasses).toEqual(['stale-base-revert', 'merge-conflict', 'main-moved-overlap']);
    expect(Object.values(l.remoteLane)).toEqual(['tsc', 4, 1, 'P2']); // route_purpose · slots_per_host · min_open_hosts · incident_severity
    expect([p.snapshotMaxAgeMin, p.kpiWindowMin, p.signalsKeepRows]).toEqual([15, 60, 2000]);
  });
  test('a missing number of a wired stage is refused · an undeclared stage is refused', () => {
    const a = doc(); delete a.stages!.land!.ceiling;
    expect(() => parseStageSlotsPolicy(a)).toThrow('stage-slots policy: invalid stages.land.ceiling');
    const b = doc(); delete b.stages!.release;
    expect(() => parseStageSlotsPolicy(b)).toThrow('stage-slots policy: stages.release missing (declare it, wired: false when not connected)');
  });
});

describe('sustainedOver (the hand pool shares it)', () => {
  const s = (min: number, v: number) => ({ at: T + min * M, v });
  test('anchor at the window start · every sample over · no gap', () => {
    expect(sustainedOver([s(0, 3), s(5, 3), s(10, 3)], T + 10 * M, 10, 12, (x) => x.v > 2)).toBe(true);
    expect(sustainedOver([s(5, 3), s(10, 3)], T + 10 * M, 10, 12, (x) => x.v > 2)).toBe(false);
    expect(sustainedOver([s(0, 3), s(5, 1), s(10, 3)], T + 10 * M, 10, 12, (x) => x.v > 2)).toBe(false);
    expect(sustainedOver([s(-20, 3), s(10, 3)], T + 10 * M, 10, 12, (x) => x.v > 2)).toBe(false);
  });
});

describe('lane', () => {
  const h = (host: string, o: Partial<LaneHost> = {}): LaneHost => ({ host, ok: true, why: 'ok', capacity: null, active: 0, ...o });
  /** A host with a RES host-slot capacity row (`total`) and `used` active leases. */
  const leased = (host: string, total: number, used: number): LaneHost => h(host, { capacity: total, active: used });
  const lanePolicy = parseStageSlotsPolicy(doc()).stages.land!.remoteLane; // the shipped slots_per_host 4 · min_open_hosts 1
  test('room = min(slots_per_host, free leases) · unhealthy = 0', () => {
    expect([hostRoom(h('a'), lanePolicy), hostRoom(leased('a', 6, 4), lanePolicy), hostRoom(h('a', { ok: false }), lanePolicy)]).toEqual([4, 2, 0]);
  });
  test('the least busy hosts the need asks for · the rest closed with why', () => {
    const l = planRemoteLane({ hosts: [leased('a', 4, 3), h('b'), h('c')], need: 5, prevOpen: [], policy: lanePolicy });
    expect(l.open).toEqual([{ host: 'b', room: 4 }, { host: 'c', room: 4 }]);
    expect([l.room, l.roomAll]).toEqual([8, 9]);
    expect(l.closed).toEqual([{ host: 'a', why: 'not needed for the slot count' }]);
    expect(ratchetOrder(l.open, 5)).toEqual(['b', 'c', 'b', 'c', 'b']);
  });
  test('a host open before that is gone from the registry drops', () => {
    expect(planRemoteLane({ hosts: [h('a')], need: 2, prevOpen: ['a', 'z'], policy: lanePolicy }).dropped).toEqual([{ host: 'z', why: 'gone from the world registry' }]);
  });
});

describe('cap plan · signals · KPI · consumer read', () => {
  const p = parseStageSlotsPolicy(doc()).stages.land!;
  /** One land signal row: `min` after T, `waiting` for a slot, run with `slots`. */
  const row = (min: number, waiting: number, slots: number, stage = 'land') => ({ at: new Date(T + min * M).toISOString(), stage, waiting, cap: slots, done: 1, refused: {} });
  const rows = [row(0, 9, 4), row(5, 9, 4), row(10, 9, 4)];
  test('waiting 9 ÷ 4 for 10 min → +2', () => {
    const r = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: stageSignals(rows, 'land'), current: 4, lastChangeAt: null, laneRoom: 12, ghShareLeft: null });
    expect([r.cap, r.delta, r.blocked ?? null, r.waitPerSlot]).toEqual([6, 2, null, 2.25]);
  });
  test('the lane room bounds the cap whatever the rule says', () => {
    const r = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: stageSignals(rows, 'land'), current: 8, lastChangeAt: null, laneRoom: 3, ghShareLeft: null });
    expect([r.cap, r.blocked]).toEqual([3, 'host-room']);
  });
  test('wait p50 over the window · rows of another stage skipped', () => {
    const sig = stageSignals([...rows, row(0, 99, 1, 'test'), row(1, 1, 4)], 'land');
    expect(waitP50(sig, T + 10 * M, 60)).toBe(9);
  });
  test('the consumer read: fresh → cap and hosts · future-dated or stale → null', () => {
    const slots = 6; // a cap the guardian wrote (fixture)
    const snap = { at: new Date(T).toISOString(), stages: { land: { cap: slots, ratchetHosts: ['a', 'b', 'bad host'], why: 'w' } } };
    const read = landSlotsFrom(snap, T + 5 * M, 15);
    expect([read?.cap, read?.ratchetHosts, read?.why]).toEqual([6, ['a', 'b'], 'w']);
    expect([landSlotsFrom(snap, T + 16 * M, 15), landSlotsFrom(snap, T - 5 * M, 15), landSlotsFrom(null, T, 15)]).toEqual([null, null, null]);
  });
});
