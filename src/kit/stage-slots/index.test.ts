// STAGE-SLOTS-BY-PRESSURE — the policy reader, the shared sustained fold, the lane and the cap plan (literal expectations).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { carriedSignalOf, hostRoom, isBehind, landSignalOf, landSlotsFrom, parseStageSlotsPolicy, planRemoteLane, planStageCap, ratchetOrder, reviewSignalOf, reviewSlotsFrom, stageSignals, stageSlotsTick, sustainedOver, waitP50, type LaneHost, type StageSlotsSnapshotLand, type StageSlotsSnapshotReview } from './index.js';

const root = join(import.meta.dir, '../../..');
const doc = () => parse(readFileSync(join(root, 'graphs/policies/stage-slots.yaml'), 'utf8')) as Record<string, Record<string, Record<string, unknown>>>;
const M = 60_000; // one minute in ms (test clock unit)
const T = Date.UTC(2026, 10, 29, 12, 0);

describe('policy (graphs/policies/stage-slots.yaml)', () => {
  test('the live file: land ⊕ review wired with the YAML numbers · release/impl/test «미배선»', () => {
    const p = parseStageSlotsPolicy(doc());
    expect(Object.keys(p.stages)).toEqual(['review', 'land', 'release', 'impl', 'test']);
    expect([p.stages.release, p.stages.impl, p.stages.test]).toEqual([null, null, null]);
    const r = p.stages.review!;
    expect([r.start, r.floor, r.ceiling, r.waitPerSlotUp, r.sustainMin, r.stepUp, r.conflictRateDown, r.stepDown, r.cooldownMin, r.perReviewerSlots, r.remoteLane]).toEqual([2, 1, 8, 2, 10, 2, 0.3, 2, 10, 4, null]);
    expect(r.conflictClasses).toEqual(['overload']);
    expect([r.silence, r.behind]).toEqual([{ incidentAfterMin: 15, owner: 'GUARDIAN', severity: 'P3' }, { gapRatio: 0.5, waitPerSlotUp: 1, target: 'lands_per_hour' }]);
    const l = p.stages.land!;
    expect([l.start, l.floor, l.ceiling, l.waitPerSlotUp, l.sustainMin, l.stepUp, l.conflictRateDown, l.conflictWindowMin, l.conflictMinAttempts, l.stepDown, l.cooldownMin, l.signalMaxAgeMin, l.ghMinShareLeft])
      .toEqual([4, 1, 12, 2, 10, 2, 0.3, 30, 3, 2, 10, 12, 0.2]);
    expect(l.conflictClasses).toEqual(['stale-base-revert', 'merge-conflict', 'main-moved-overlap']);
    expect(Object.values(l.remoteLane!)).toEqual(['tsc', 4, 1, 'P2']); // route_purpose · slots_per_host · min_open_hosts · incident_severity
    expect([l.silence, l.behind, l.perReviewerSlots]).toEqual([{ incidentAfterMin: 15, owner: 'TRAIN-MANAGER', severity: 'P2' }, { gapRatio: 0.5, waitPerSlotUp: 1, target: 'lands_per_hour' }, null]);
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
  const lanePolicy = parseStageSlotsPolicy(doc()).stages.land!.remoteLane!; // the shipped slots_per_host 4 · min_open_hosts 1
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

describe('STAGE-SLOTS-AUTO (CEO 11-30 17:5x) · no-signal hold · target link · carried rows · review', () => {
  const p = parseStageSlotsPolicy(doc()).stages.land!;
  const row = (min: number, waiting: number, slots: number) => ({ at: new Date(T + min * M).toISOString(), stage: 'land', waiting, cap: slots, done: 0, refused: {} });
  test('no fresh signal at cap 1 → start 4, never the floor (17:43 실측 cap 1 «no-signal»)', () => {
    const r = planStageCap({ now: T + 43 * M, stage: 'land', policy: p, signals: stageSignals([row(0, 6, 1)], 'land'), current: 1, lastChangeAt: null, lastGood: 1, laneRoom: 16, ghShareLeft: null });
    expect([r.cap, r.delta, r.blocked]).toEqual([4, 3, 'no-signal']);
  });
  test('no fresh signal with a judged cap above start → that cap stays', () => {
    const r = planStageCap({ now: T + 43 * M, stage: 'land', policy: p, signals: [], current: 8, lastChangeAt: null, lastGood: 8, laneRoom: 16, ghShareLeft: null });
    expect([r.cap, r.blocked]).toEqual([8, 'no-signal']);
  });
  test('behind = measured under target × 0.5 · unmeasured is never behind', () => {
    expect([isBehind({ measured: 5, target: 20 }, 0.5), isBehind({ measured: 10, target: 20 }, 0.5), isBehind(null, 0.5)]).toEqual([true, false, false]);
  });
  test('behind target: waiting 6 at cap 3 (2 per slot, not over 2) still steps +2 · on target it holds', () => {
    const sig = stageSignals([row(0, 6, 3), row(5, 6, 3), row(10, 6, 3)], 'land');
    const behind = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: sig, current: 3, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 5, target: 20 } });
    const onTarget = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: sig, current: 3, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 18, target: 20 } });
    expect([behind.cap, onTarget.cap]).toEqual([5, 3]);
  });
  test('behind target: a long queue steps by the queue (19 waiting at cap 1 → 10)', () => {
    const sig = stageSignals([row(0, 19, 1), row(5, 19, 1), row(10, 19, 1)], 'land');
    const r = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: sig, current: 1, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 5, target: 20 } });
    expect([r.cap, r.delta]).toEqual([10, 9]);
  });
  test('carried row = the last waiting, done 0, marked · none without a prior row', () => {
    const c = carriedSignalOf([{ ...row(0, 6, 1), reviewWaiting: 2 }], 'land', new Date(T + 5 * M), 'land tick holds the lock');
    expect(c).toEqual({ at: new Date(T + 5 * M).toISOString(), stage: 'land', waiting: 6, cap: 1, done: 0, refused: {}, reviewWaiting: 2, carried: 'land tick holds the lock' }); // 출처: #41001 literal fixture (STAGE-SLOTS-AUTO)
    expect(carriedSignalOf([], 'land', new Date(T), 'x')).toBe(null);
  });
  test('the land signal counts the review-required holds', () => {
    const s = landSignalOf({ landed: [], decisions: [{ action: 'wait', cls: 'review-required', why: 'security-4' }, { action: 'wait', why: 'slots 1 full' }] }, [], 1, new Date(T), new Date(T));
    expect([s.waiting, s.reviewWaiting]).toEqual([1, 1]);
  });
  test('silence ≥ 15 min → incident flag on the snapshot · fresh rows → none', () => {
    const policy = parseStageSlotsPolicy(doc());
    const silent = stageSlotsTick({ now: T + 20 * M, policy, signalRows: [row(0, 3, 4)], prev: null, hosts: [{ host: 'a', ok: true, why: 'ok', capacity: null, active: 0 }], ghShareLeft: null, review: { unblocked: ['terra', 'claude-acp'] } });
    const fresh = stageSlotsTick({ now: T + 5 * M, policy, signalRows: [row(0, 3, 4)], prev: null, hosts: [{ host: 'a', ok: true, why: 'ok', capacity: null, active: 0 }], ghShareLeft: null, review: { unblocked: ['terra', 'claude-acp'] } });
    const land = (x: typeof silent) => (x.snapshot.stages.land as StageSlotsSnapshotLand).silence;
    expect([land(silent), land(fresh)]).toEqual([{ min: 20, incident: true, owner: 'TRAIN-MANAGER', severity: 'P2' }, { min: 5, incident: false, owner: 'TRAIN-MANAGER', severity: 'P2' }]); // 출처: #41001 literal fixture (STAGE-SLOTS-AUTO)
  });
  test('review: room = unblocked halves × 4 · signal row · consumer read', () => {
    const policy = parseStageSlotsPolicy(doc());
    const rv = (min: number, waiting: number, cap: number) => reviewSignalOf({ waiting, inflight: cap, cap, done: 1, overload: 0 }, new Date(T + min * M));
    const t = stageSlotsTick({ now: T + 10 * M, policy, signalRows: [rv(0, 8, 2), rv(5, 8, 2), rv(10, 8, 2)], prev: null, hosts: [], ghShareLeft: null, review: { unblocked: ['claude-acp'] } });
    const st = t.snapshot.stages.review as StageSlotsSnapshotReview;
    expect([st.cap, st.room, st.reviewers]).toEqual([4, 4, ['claude-acp']]);
    expect(rv(0, 1, 2)).toEqual({ at: new Date(T).toISOString(), stage: 'review', waiting: 1, inflight: 2, cap: 2, done: 1, refused: {} }); // 출처: #41001 literal fixture (STAGE-SLOTS-AUTO)
    expect([reviewSlotsFrom(t.snapshot, T + 11 * M, 15)?.cap, reviewSlotsFrom(t.snapshot, T + 30 * M, 15)]).toEqual([4, null]);
  });
});
