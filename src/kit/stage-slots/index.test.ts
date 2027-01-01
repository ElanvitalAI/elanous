// STAGE-SLOTS-BY-PRESSURE — the policy reader, the shared sustained fold, the lane and the cap plan (literal expectations).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { CONFLICT_SIGNAL_CLASSES, LAND_LOSS_CLASS, activeTickBridges, carriedSignalOf, hostRoom, implSignalOf, implSlotsFrom, isBehind, landSignalOf, landSmartMergeSignalOf, landSlotsFrom, parseStageSlotsPolicy, planRemoteLane, planStageCap, ratchetOrder, releaseSignalOf, releaseSlotsFrom, reviewSignalOf, reviewSlotsFrom, stageSignals, stageSlotsTick, stageWaitP50Map, sustainedOver, testSignalOf, testSlotsFrom, waitP50, type LaneHost, type StageSlotsSnapshotLand, type StageSlotsSnapshotReview, type StageSlotsSnapshotStage } from './index.js';
import { fleetInflight, landCarryIntervalMs, landTickInfo, recordLandCarriedSignal, recordStageSignal, reviewRoomReviewers, stageSignalsPath } from './live.js';
import { queueSignals } from './queues.js';

const root = join(import.meta.dir, '../../..');
const doc = () => parse(readFileSync(join(root, 'graphs/policies/stage-slots.yaml'), 'utf8')) as Record<string, Record<string, Record<string, unknown>>>;
const M = 60_000; // one minute in ms (test clock unit)
const T = Date.UTC(2026, 10, 29, 12, 0);

describe('policy (graphs/policies/stage-slots.yaml)', () => {
  test('the live file: all declared stages are wired with YAML numbers', () => {
    const p = parseStageSlotsPolicy(doc());
    expect(Object.keys(p.stages)).toEqual(['review', 'land', 'release', 'impl', 'test', 'author', 'fleet-impl', 'judge', 'repair', 'cheap-check', 'cleanup', 'gate', 'rail']);
    expect([p.stages.release, p.stages.impl, p.stages.test].every((s) => s !== null)).toBe(true);
    const t = p.stages.test!;
    expect([t.start, t.floor, t.ceiling, t.stepUp, t.stepDown, t.remoteLane?.routePurpose]).toEqual([6, 6, 12, 2, 2, 'pregate']);
    const im = p.stages.impl!;
    expect([im.start, im.floor, im.ceiling, im.stepUp, im.stepDown, im.remoteLane?.routePurpose]).toEqual([4, 1, 40, 2, 2, 'hand-placement']);
    const rel = p.stages.release!;
    expect([rel.start, rel.floor, rel.ceiling, rel.stepUp, rel.stepDown, rel.ghMinShareLeft]).toEqual([1, 1, 4, 1, 1, 0.1]);
    const r = p.stages.review!;
    expect([r.start, r.floor, r.ceiling, r.waitPerSlotUp, r.sustainMin, r.stepUp, r.conflictRateDown, r.stepDown, r.cooldownMin, r.perReviewerSlots, r.remoteLane]).toEqual([2, 1, 8, 2, 10, 2, 0.3, 2, 10, 4, null]);
    expect(r.conflictClasses).toEqual(['overload']);
    expect([r.silence, r.behind]).toEqual([{ incidentAfterMin: 15, owner: 'GUARDIAN', severity: 'P3' }, { gapRatio: 0.5, waitPerSlotUp: 1, target: 'lands_per_hour', holdDown: false }]);
    const l = p.stages.land!;
    // LAND-SLOTS-NO-FIXED-BOUNDS: no ceiling · floor 1 · proportional steps (null) · sustain = cooldown = the 5-min signal period.
    expect([l.start, l.floor, l.ceiling, l.waitPerSlotUp, l.sustainMin, l.stepUp, l.conflictRateDown, l.conflictWindowMin, l.conflictMinAttempts, l.stepDown, l.cooldownMin, l.signalMaxAgeMin, l.ghMinShareLeft])
      .toEqual([4, 1, Infinity, 2, 5, null, 0.3, 30, 3, null, 5, 12, 0.2]);
    expect(l.conflictClasses).toEqual(['unmerged-conflict']);
    expect(Object.values(l.remoteLane!)).toEqual(['tsc', null, null, 0.25, 'capacity', null, 1, 'P2']); // route_purpose · slots_per_host (measured) · headroom (live fills) · unmeasured_cpu_share · room_basis (LAND-SLOTS-CAPACITY-ROOM) · overload line (live fills) · min_open_hosts · incident_severity
    expect([l.silence, l.behind, l.perReviewerSlots]).toEqual([{ incidentAfterMin: 15, owner: 'TRAIN-MANAGER', severity: 'P2' }, { gapRatio: 0.5, waitPerSlotUp: 1, target: 'lands_per_hour', holdDown: true, stepUpOnQueue: true }, null]);
    expect([p.snapshotMaxAgeMin, p.kpiWindowMin, p.signalsKeepRows]).toEqual([15, 60, 2000]);
  });
  test('a missing number of a wired stage is refused · an undeclared stage is refused', () => {
    const a = doc(); delete a.stages!.land!.signal_period_min;
    expect(() => parseStageSlotsPolicy(a)).toThrow('stage-slots policy: invalid stages.land.sustain_min (or declare signal_period_min)');
    const w = doc(); delete w.stages!.land!.wait_per_slot_up;
    expect(() => parseStageSlotsPolicy(w)).toThrow('stage-slots policy: invalid stages.land.wait_per_slot_up');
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
  // 출처: R-TST36 장면 리터럴(독립 · ⌊ncpu × headroom − load1⌋ 손계산 · 충돌 40% → cap 10 × 0.6 = 6)
  const lanePolicy = { slotsPerHost: 4, minOpenHosts: 1 }; // a fixed-room lane (fixture · the shipped lane is measured)
  test('room = min(slots_per_host, free leases) · unhealthy = 0', () => {
    expect([hostRoom(h('a'), lanePolicy), hostRoom(leased('a', 6, 4), lanePolicy), hostRoom(h('a', { ok: false }), lanePolicy)]).toEqual([4, 2, 0]);
  });
  test('measured room (shipped lane): ⌊ncpu × headroom − load1⌋ · over the headroom = 0 · nothing known = 1 · cores known, headroom unknown = ⌊10 × 0.25⌋ = 2 · leases still bound it', () => {
    const shipped = parseStageSlotsPolicy(doc()).stages.land!.remoteLane!;
    const live = { ...shipped, headroom: 0.6 };
    // 출처: R-TST36 장면 리터럴(독립 · ⌊ncpu × headroom − load1⌋ 손계산 · 충돌 40% → cap 10 × 0.6 = 6)
    expect([hostRoom(h('a', { ncpu: 10, load1: 2 }), live), hostRoom(h('a', { ncpu: 10, load1: 7 }), live), hostRoom(h('a'), live), hostRoom(h('a', { ncpu: 10, load1: 2, capacity: 5, active: 4 }), live), hostRoom(h('a', { ncpu: 10, load1: 2 }), shipped)])
      .toEqual([4, 0, 1, 1, 2]);
    const l = planRemoteLane({ hosts: [h('a', { ncpu: 10, load1: 7 })], need: 1, prevOpen: ['a'], policy: live });
    expect(l.dropped).toEqual([{ host: 'a', why: 'host load 7/10 over the headroom' }]);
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
  test('down in proportion to the loss: 40 % losses (conflicts smart-merge could not merge) at cap 10 → 6 · no fixed step', () => {
    const lp = parseStageSlotsPolicy(doc()).stages.land!;
    // 출처: R-TST36 장면 리터럴(독립 · ⌊ncpu × headroom − load1⌋ 손계산 · 충돌 40% → cap 10 × 0.6 = 6)
    const sig = stageSignals([0, 5, 10].map((m) => ({ at: new Date(T + m * M).toISOString(), stage: 'land', waiting: 3, cap: 10, done: 3, refused: { 'unmerged-conflict': 2 } })), 'land');
    const r = planStageCap({ now: T + 10 * M, stage: 'land', policy: lp, signals: sig, current: 10, lastChangeAt: null, laneRoom: 40, ghShareLeft: null });
    expect([r.cap, r.conflictRate]).toEqual([6, 0.4]);
  });
  const p = parseStageSlotsPolicy(doc()).stages.land!;
  /** One land signal row: `min` after T, `waiting` for a slot, run with `slots`. */
  const row = (min: number, waiting: number, slots: number, stage = 'land') => ({ at: new Date(T + min * M).toISOString(), stage, waiting, cap: slots, done: 1, refused: {} });
  const rows = [row(0, 9, 4), row(5, 9, 4), row(10, 9, 4)];
  test('waiting 9 ÷ 4 for one signal period → one jump to ⌈9 ÷ 2⌉ = 5', () => {
    const r = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: stageSignals(rows, 'land'), current: 4, lastChangeAt: null, laneRoom: 12, ghShareLeft: null });
    expect([r.cap, r.delta, r.blocked ?? null, r.waitPerSlot]).toEqual([5, 1, null, 2.25]);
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
  test('behind target: waiting 6 at cap 3 (2 per slot, not over 2) jumps to ⌈6 ÷ 1⌉ = 6 · on target it holds', () => {
    const sig = stageSignals([row(0, 6, 3), row(5, 6, 3), row(10, 6, 3)], 'land');
    const behind = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: sig, current: 3, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 5, target: 20 } });
    const onTarget = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: sig, current: 3, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 18, target: 20 } });
    expect([behind.cap, onTarget.cap]).toEqual([6, 3]);
  });
  test('behind target: a long queue jumps by the queue (19 waiting at cap 1 → 19 · the lane room 16 bounds it)', () => {
    const sig = stageSignals([row(0, 19, 1), row(5, 19, 1), row(10, 19, 1)], 'land');
    const r = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: sig, current: 1, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 5, target: 20 } });
    expect([r.cap, r.delta, r.blocked]).toEqual([16, 15, 'host-room']);
  });
  test('carried row = the last waiting, done 0, marked · none without a prior row', () => {
    const c = carriedSignalOf([{ ...row(0, 6, 1), reviewWaiting: 2 }], 'land', new Date(T + 5 * M), 'land tick holds the lock');
    expect(c).toEqual({ at: new Date(T + 5 * M).toISOString(), stage: 'land', waiting: 6, cap: 1, done: 0, refused: {}, reviewWaiting: 2, carried: 'land tick holds the lock' }); // 출처: #41001 literal fixture (STAGE-SLOTS-AUTO)
    expect(carriedSignalOf([], 'land', new Date(T), 'x')).toBe(null);
  });
  test('LAND-CAPACITY-AUTOSCALE ①: a ready head left by the tick budget is a capacity wait too · the landable backlog rides along (12-02 07:34Z: ready 124 · signal «대기 0»)', () => {
    const decisions = [
      { action: 'wait', why: 'slots 16 full' }, { action: 'wait', why: 'tick budget spent · next tick' }, { action: 'wait', why: 'tick budget spent · next tick' },
      { action: 'wait', cls: 'main-moved-overlap', why: 'same files landed this tick' }, { action: 'wait', why: 'land in flight' },
    ];
    const s = landSignalOf({ landed: [], decisions, backlog: { count: 22, ageP50Min: 94, ageMaxMin: 5350 } }, [], 16, new Date(T), new Date(T));
    expect([s.waiting, s.deferred, s.ready, s.readyAgeP50Min, s.readyAgeMaxMin]).toEqual([3, 2, 22, 94, 5350]);
    const plain = landSignalOf({ landed: [], decisions: [{ action: 'wait', why: 'slots 1 full' }] }, [], 1, new Date(T), new Date(T));
    expect(['deferred' in plain, 'ready' in plain]).toEqual([false, false]);
  });
  test('the land signal counts the review-required holds', () => {
    const s = landSignalOf({ landed: [], decisions: [{ action: 'wait', cls: 'review-required', why: 'security-4' }, { action: 'wait', why: 'slots 1 full' }] }, [], 1, new Date(T), new Date(T));
    expect([s.waiting, s.reviewWaiting]).toEqual([1, 1]);
  });
  test('LAND-TICK-CEILING: a conflict counts only after the PR took a slot (12-01 replay: 4 zombie conflicts, 1 land)', () => {
    const at = new Date(T).toISOString();
    const rows = [
      { at, event: 'refused', cls: 'merge-conflict', pr: 39998 }, { at, event: 'refused', cls: 'merge-conflict', pr: 40515 },
      { at, event: 'refused', cls: 'merge-conflict', pr: 40558 }, { at, event: 'refused', cls: 'merge-conflict', pr: 40655 },
      { at, event: 'decision', action: 'wait', cls: 'main-moved-overlap', pr: 41090 },
      { at, event: 'landing', pr: 41082 }, { at, event: 'landed', pr: 41082 },
      { at, event: 'landing', pr: 41083 }, { at, event: 'refused', cls: 'merge-conflict', pr: 41083 },
      { at, event: 'decision', action: 'refuse', cls: 'tsc', pr: 41084 },
    ];
    const s = landSignalOf({ landed: [41082], decisions: [] }, rows, 3, new Date(T), new Date(T));
    expect(s.refused).toEqual({ 'unmerged-conflict': 1, tsc: 1 });
  });
  test('SLOTS-SMART-MERGE-AWARE: the YAML land loss class is the one the signal writes · the churn classes stay detection only', () => {
    const yamlClasses = (doc().stages!.land as Record<string, unknown>).conflict_classes as string[];
    expect(yamlClasses).toEqual([LAND_LOSS_CLASS]);
    expect([...CONFLICT_SIGNAL_CLASSES]).toEqual(['stale-base-revert', 'merge-conflict', 'main-moved-overlap']);
  });
  test('LAND-TICK-CEILING: zombie conflicts no longer pin the cap — 25 waiting at cap 1 for 10 min → up', () => {
    const p = parseStageSlotsPolicy(doc()).stages.land!;
    const sig = stageSignals([0, 5, 10].map(m => ({ at: new Date(T + m * M).toISOString(), stage: 'land', waiting: 25, cap: 1, done: 1, refused: {} })), 'land'); // 출처: #41128 (12-01 실측 stage-slots.json 대기 25 · cap 1)
    const r = planStageCap({ now: T + 10 * M, stage: 'land', policy: p, signals: sig, current: 1, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 6, target: 20 } });
    expect(r.cap).toBeGreaterThanOrEqual(4); // 출처: #41128 (천장 ≥ 24/h = 슬롯 4 × 틱 10분)
  });
  test('SLOT-CONFLICT-EXCLUDE-SERIAL: 10 serial waits (main-moved-overlap) + 0 genuine conflicts keeps cap; 40% genuine conflicts steps down', () => {
    const p = parseStageSlotsPolicy(doc()).stages.land!;
    // 1. Even if main-moved-overlap occurs after a PR took a slot, landSignalOf excludes it from refused.
    const at = new Date(T).toISOString();
    const serialRows = Array.from({ length: 10 }, (_, i) => [
      { at, event: 'landing', pr: 42000 + i },
      { at, event: 'refused', cls: 'main-moved-overlap', pr: 42000 + i },
    ]).flat();
    const sigFromTick = landSignalOf({ landed: [42100, 42101, 42102], decisions: [] }, serialRows, 12, new Date(T), new Date(T));
    expect(sigFromTick.refused).toEqual({});

    // 2. Even if historical signal rows carry 10 main-moved-overlap counts + 0 genuine conflicts -> cap stays 12.
    const serialOnly = stageSignals(
      [{ at: new Date(T).toISOString(), stage: 'land', waiting: 2, cap: 12, done: 6, refused: { 'main-moved-overlap': 10 } }], // 출처: 내부 문서 `CONDUCTOR`
      'land',
    );
    const kept = planStageCap({ now: T, stage: 'land', policy: p, signals: serialOnly, current: 12, lastChangeAt: null, laneRoom: 16, ghShareLeft: null });
    expect(kept.cap).toBe(12);
    expect(kept.conflictRate).toBe(0);

    // 3. 40% genuine conflicts (4 unmerged-conflict / 10 total attempts, 10 serial waits excluded) -> cap steps down below 12.
    const realConflict = stageSignals(
      [{ at: new Date(T).toISOString(), stage: 'land', waiting: 2, cap: 12, done: 6, refused: { 'unmerged-conflict': 4, 'main-moved-overlap': 10 } }], // 출처: 내부 문서 `CONDUCTOR`
      'land',
    );
    const down = planStageCap({ now: T, stage: 'land', policy: p, signals: realConflict, current: 12, lastChangeAt: null, laneRoom: 16, ghShareLeft: null });
    expect(down.conflictRate).toBeCloseTo(0.4, 5);
    expect(down.cap).toBeLessThan(kept.cap);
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
  test('all 5 stages live: test, impl, release scale up on sustained waiting, down on failures, respect bounds, and report per-stage waitP50', () => {
    const policy = parseStageSlotsPolicy(doc());
    const mkHost = (host: string, capacity: number): LaneHost => ({ host, ok: true, why: 'ok', capacity, active: 0 });
    const mkLand = (m: number, waiting: number, cap: number, done: number) => ({ at: new Date(T + m * M).toISOString(), stage: 'land', waiting, cap, done, refused: {} });
    const mkTest = (m: number, waiting: number, cap: number, done: number, refused?: Record<string, number>) => testSignalOf({ waiting, cap, done, ...(refused ? { refused } : {}) }, new Date(T + m * M));
    const mkImpl = (m: number, waiting: number, cap: number, done: number, refused?: Record<string, number>) => implSignalOf({ waiting, cap, done, ...(refused ? { refused } : {}) }, new Date(T + m * M));
    const mkRev = (m: number, waiting: number, cap: number, done: number) => reviewSignalOf({ waiting, inflight: cap, cap, done, overload: 0 }, new Date(T + m * M));
    const mkRel = (m: number, waiting: number, cap: number, done: number, refused?: Record<string, number>) => releaseSignalOf({ waiting, cap, done, ...(refused ? { refused } : {}) }, new Date(T + m * M));
    const hosts: LaneHost[] = [mkHost('gate-a', 4), mkHost('gate-b', 4)];
    const implHosts: LaneHost[] = [mkHost('hand-a', 6), mkHost('hand-b', 6)];
    const rows = [0, 5, 10].flatMap((m) => [
      mkLand(m, 3, 4, 2),
      mkTest(m, 10, 4, 2),
      mkImpl(m, 12, 4, 2),
      mkRev(m, 2, 2, 2),
      mkRel(m, 3, 1, 1),
    ]);
    const r = stageSlotsTick({ now: T + 10 * M, policy, signalRows: rows, prev: null, hosts, testHosts: hosts, implHosts, ghShareLeft: 0.8, review: { unblocked: ['terra', 'claude-acp'] } });
    const stTest = r.snapshot.stages.test as StageSlotsSnapshotStage;
    const stImpl = r.snapshot.stages.impl as StageSlotsSnapshotStage;
    const stRel = r.snapshot.stages.release as StageSlotsSnapshotStage;
    expect([stTest.cap, stImpl.cap, stRel.cap]).toEqual([6, 6, 2]);
    expect([testSlotsFrom(r.snapshot, T + 11 * M, 15)?.cap, implSlotsFrom(r.snapshot, T + 11 * M, 15)?.cap, releaseSlotsFrom(r.snapshot, T + 11 * M, 15)?.cap]).toEqual([6, 6, 2]);
    expect(stageWaitP50Map(r.snapshot)).toEqual({ land: 3, test: 10, impl: 12, review: 2, release: 3, author: null, 'fleet-impl': null, judge: null, repair: null, 'cheap-check': null, cleanup: null, gate: null, rail: null });

    // Failure surge steps down test/impl/release
    const failRows = [0, 5, 10].flatMap((m) => [
      mkTest(20 + m, 10, 6, 1, { 'pregate-timeout': 2 }),
      mkImpl(20 + m, 12, 6, 1, { 'first-turn-fail': 2 }),
      mkRel(20 + m, 3, 2, 1, { 'rehearsal-red': 1 }),
    ]);
    const rDown = stageSlotsTick({ now: T + 30 * M, policy, signalRows: failRows, prev: r.snapshot, hosts, testHosts: hosts, implHosts, ghShareLeft: 0.8, review: { unblocked: ['terra', 'claude-acp'] } });
    expect([
      (rDown.snapshot.stages.test as StageSlotsSnapshotStage).cap,
      (rDown.snapshot.stages.impl as StageSlotsSnapshotStage).cap,
      (rDown.snapshot.stages.release as StageSlotsSnapshotStage).cap,
    ]).toEqual([6, 4, 1]);   // test holds at its live floor 6 (LAND-30-RECEIPT-SUPPLY)
  });
});

describe('SLOTS-SMART-MERGE-AWARE (12-01 16:3x «스마트 머지 정책이 있는데 너무 구시대적»)', () => {
  const p = parseStageSlotsPolicy(doc()).stages.land!;
  const at = new Date(T).toISOString();
  test('a post-slot conflict handed to smart-merge = overlap detail · one no refresh can take = the loss', () => {
    const rows = [
      { at, event: 'landing', pr: 1, head: 'a' }, { at, event: 'refused', cls: 'merge-conflict', pr: 1, head: 'a', autoMerge: true },
      { at, event: 'landing', pr: 2, head: 'b' }, { at, event: 'refused', cls: 'stale-base-revert', pr: 2, head: 'b', autoMerge: true },
      { at, event: 'landing', pr: 3, head: 'c' }, { at, event: 'refused', cls: 'merge-conflict', pr: 3, head: 'c' },
      { at, event: 'decision', action: 'wait', cls: 'main-moved-overlap', pr: 4, head: 'd' },
    ];
    const s = landSignalOf({ landed: [], decisions: [] }, rows, 4, new Date(T), new Date(T));
    expect([s.refused, s.overlap]).toEqual([{ 'unmerged-conflict': 1 }, { 'merge-conflict': 1, 'stale-base-revert': 1 }]);
  });
  test('smart-merge outcomes of slot-taking heads: semantic-conflict = loss · auto-merged = detail · persist / no-slot / synthetic skipped', () => {
    const ledger = [{ at, event: 'landing', pr: 1, head: 'a' }, { at, event: 'landing', pr: 2, head: 'b' }, { at, event: 'landing', pr: 5, head: 'e' }];
    const outcomes = [
      { at, event: 'smart-merge', pr: 1, head: 'a', result: 'auto-merged' }, { at, event: 'smart-merge', pr: 2, head: 'b', result: 'semantic-conflict' },
      { at, event: 'smart-merge', pr: 5, head: 'e', result: 'semantic-conflict', persist: true }, { at, event: 'smart-merge', pr: 9, head: 'z', result: 'semantic-conflict' },
      { at, event: 'smart-merge', pr: 1, head: 'a', result: 'semantic-conflict', synthetic: true },
    ];
    expect(landSmartMergeSignalOf(outcomes, [...ledger, ...outcomes], 3, 4, new Date(T))).toEqual({ at, stage: 'land', waiting: 3, cap: 4, done: 0, refused: { 'unmerged-conflict': 1 }, smartMerged: 1, outcome: 'smart-merge' }); // 출처: #41415 SLOTS-SMART-MERGE-AWARE literal fixture
    expect(landSmartMergeSignalOf([{ at, event: 'refused', cls: 'tsc', pr: 1, head: 'a' }], ledger, 3, 4, new Date(T))).toBe(null);
  });
  test('합성: overlap 10 (smart-merged) · real 1 · landed 8 at cap 8 → 1 ÷ 9 = 11 % → the cap holds', () => {
    const sig = stageSignals([
      { at, stage: 'land', waiting: 2, cap: 8, done: 8, refused: {}, overlap: { 'merge-conflict': 10 } }, // 출처: #41415 SLOTS-SMART-MERGE-AWARE literal fixture
      { at: new Date(T + M).toISOString(), stage: 'land', waiting: 2, cap: 8, done: 0, refused: { 'unmerged-conflict': 1 }, smartMerged: 9, outcome: 'smart-merge' }, // 출처: #41415 SLOTS-SMART-MERGE-AWARE literal fixture
    ], 'land');
    const r = planStageCap({ now: T + 5 * M, stage: 'land', policy: p, signals: sig, current: 8, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 13, target: 20 } });
    expect([r.cap, r.conflictRate, r.attempts]).toEqual([8, 0.11, 9]);
  });
  test('real losses high (5 of 8 attempts) → shrink · far behind target with a queue → hold', () => {
    const sig = stageSignals([{ at, stage: 'land', waiting: 6, cap: 8, done: 3, refused: { 'unmerged-conflict': 5 } }], 'land'); // 출처: #41415 SLOTS-SMART-MERGE-AWARE literal fixture
    const onPace = planStageCap({ now: T + 5 * M, stage: 'land', policy: p, signals: sig, current: 8, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 13, target: 20 } });
    const behind = planStageCap({ now: T + 5 * M, stage: 'land', policy: p, signals: sig, current: 8, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 4, target: 20 } });
    expect([onPace.cap, onPace.conflictRate, behind.cap]).toEqual([2, 0.63, 8]);
    expect(behind.why.endsWith('목표 미달 큼 · 대기 6 → 축소 보류(손실은 작성자 사건으로)')).toBe(true);
  });
  test('the old raw classes (merge-conflict rows from before this change) no longer shrink the cap', () => {
    const sig = stageSignals([{ at, stage: 'land', waiting: 5, cap: 12, done: 3, refused: { 'merge-conflict': 3 } }], 'land'); // 출처: #41415 SLOTS-SMART-MERGE-AWARE literal fixture
    const r = planStageCap({ now: T + 5 * M, stage: 'land', policy: p, signals: sig, current: 12, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 13, target: 20 } });
    expect([r.cap, r.conflictRate]).toEqual([12, 0]);
  });
});

describe('ALLOC-SIGNAL-GAP-CARRY · >12m gap carry & 30-min long land tick sustained judgment', () => {
  const basePolicy = parseStageSlotsPolicy(doc());
  const p = { ...basePolicy.stages.land!, remoteLane: { ...basePolicy.stages.land!.remoteLane!, headroom: 0.8 } };
  const policy = { ...basePolicy, stages: { ...basePolicy.stages, land: p } };
  const landRow = (min: number, waiting: number, cap: number, carried?: string) => ({
    at: new Date(T + min * M).toISOString(), stage: 'land', waiting, cap, done: carried ? 0 : 1, refused: {},
    ...(carried ? { carried } : {}),
  });
  // 출처: R-TST36 장면 리터럴(독립 · 16슬롯 여유 호스트 fixture — ⌊20 × 0.8 − 0⌋ = 16)
  const gateHost: LaneHost = { host: 'gate-a', ok: true, why: 'ok', capacity: 16, active: 0, ncpu: 20, load1: 0 };

  test('07:23→07:38 (15-min gap > 12m) bridged by carried row keeps «대기 누적» instead of «그대로»', () => {
    const sig = stageSignals([landRow(0, 131, 4), landRow(15, 131, 4, 'land tick holds the lock')], 'land');
    const r = planStageCap({ now: T + 15 * M, stage: 'land', policy: p, signals: sig, current: 4, lastChangeAt: null, laneRoom: 16, ghShareLeft: null });
    expect([r.cap, r.blocked]).toEqual([16, 'host-room']);
    expect(r.why).not.toContain('그대로');
    // Also holds when the real tick row lands 2 min later (anchor at 0 is bridged across start=12 by the carried row at 15).
    const after = stageSignals([landRow(0, 131, 4), landRow(15, 131, 4, 'land tick holds the lock'), landRow(17, 131, 4)], 'land');
    const rAfter = planStageCap({ now: T + 17 * M, stage: 'land', policy: p, signals: after, current: 4, lastChangeAt: null, laneRoom: 16, ghShareLeft: null });
    expect([rAfter.cap, rAfter.blocked]).toEqual([16, 'host-room']);
  });

  test('30-min long land tick: 5-min carried rows keep sustained backlog judgment at every step (5..30 min)', () => {
    const rows: Record<string, unknown>[] = [landRow(0, 30, 4)];
    for (let m = 5; m <= 30; m += 5) {
      const c = carriedSignalOf(rows, 'land', new Date(T + m * M), 'land tick in progress');
      expect(c).not.toBeNull();
      rows.push(c!);
      const t = stageSlotsTick({
        now: T + m * M, policy, signalRows: rows, prev: null,
        hosts: [gateHost],
        ghShareLeft: null,
      });
      const land = t.snapshot.stages.land as StageSlotsSnapshotLand;
      expect(land.cap).toBe(15);
      expect(land.blocked).not.toBe('no-signal');
      expect(land.silence.incident).toBe(false);
    }
  });

  test('30-min long land tick: last signal + running activeTick preserves fresh & sustained backlog even without intermediate rows', () => {
    const sig = stageSignals([landRow(0, 30, 4)], 'land');
    const activeTick = { startedAt: T + 3 * M };
    for (const m of [5, 15, 25, 30]) {
      const t = stageSlotsTick({
        now: T + m * M, policy, signalRows: [landRow(0, 30, 4)], prev: null,
        hosts: [gateHost],
        ghShareLeft: null, landActiveTick: activeTick,
      });
      const land = t.snapshot.stages.land as StageSlotsSnapshotLand;
      expect([land.cap, land.silence.incident]).toEqual([15, false]);
      expect(land.blocked).not.toBe('no-signal');
      expect(planStageCap({ now: T + m * M, stage: 'land', policy: p, signals: sig, current: 4, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, activeTick }).cap).toBe(15);
    }
  });

  test('negative controls: real >12m silence without carried/activeTick still breaks sustained, and pre-tick silence (>12m before tick start) is never masked', () => {
    // Unbridged 15-min gap (no carried flag) still breaks sustainedOver → «그대로».
    const unbridged = stageSignals([landRow(0, 131, 4), landRow(15, 131, 4)], 'land');
    const hold = planStageCap({ now: T + 15 * M, stage: 'land', policy: p, signals: unbridged, current: 4, lastChangeAt: null, laneRoom: 16, ghShareLeft: null });
    expect([hold.cap, hold.why.endsWith('— 그대로')]).toEqual([4, true]);
    // Tick started 15 min AFTER the last signal (> 12m signalMaxAgeMin): pre-tick silence is real → no-signal + silence incident.
    const preSilentTick = { startedAt: T + 15 * M };
    expect(activeTickBridges(preSilentTick, { at: T }, T + 20 * M, 12)).toBe(false);
    const t = stageSlotsTick({
      now: T + 20 * M, policy, signalRows: [landRow(0, 30, 4)], prev: null,
      hosts: [gateHost],
      ghShareLeft: null, landActiveTick: preSilentTick,
    });
    const land = t.snapshot.stages.land as StageSlotsSnapshotLand;
    expect([land.blocked, land.silence.incident]).toEqual(['no-signal', true]);
  });

  test('live helpers: landCarryIntervalMs reads YAML 5 min · recordLandCarriedSignal appends carried rows · landTickInfo reads live lock mtime', () => {
    expect(landCarryIntervalMs()).toBe(5 * M);
    const rootDir = mkdtempSync(join(tmpdir(), 'stage-slots-carry-'));
    const sigPath = stageSignalsPath(rootDir);
    expect(recordStageSignal(landRow(0, 24, 4), { path: sigPath })).toBe(true);
    // Within minGapMs (30s) → skipped; at +5m → appended with carried tag.
    expect(recordLandCarriedSignal(new Date(T + 30_000), 'land tick in progress', { stateRoot: rootDir })).toBe(false);
    expect(recordLandCarriedSignal(new Date(T + 5 * M), 'land tick in progress', { stateRoot: rootDir })).toBe(true);
    const parsed = readFileSync(sigPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(parsed.length).toBe(2);
    expect([parsed[1]!.waiting, parsed[1]!.cap, parsed[1]!.done, parsed[1]!.carried]).toEqual([24, 4, 0, 'land tick in progress']);
    // Live tick.lock with current pid returns startedAt matching lock file mtime.
    const lockDir = join(rootDir, 'land-graph');
    mkdirSync(lockDir, { recursive: true });
    const lockPath = join(lockDir, 'tick.lock');
    writeFileSync(lockPath, String(process.pid));
    const lockAt = new Date(T + 2 * M);
    utimesSync(lockPath, lockAt, lockAt);
    const info = landTickInfo(rootDir);
    expect(info).not.toBeNull();
    expect(Math.trunc((info!.startedAt ?? 0) / 1000)).toBe(Math.trunc(lockAt.getTime() / 1000));
  });
});

test('STAGE-SLOTS-WAIT-P50-AUTHOR publishes minute medians and grows the author cap under pressure', () => {
  const at = (m: number) => new Date(T + m * M).toISOString();
  const signalRows = [0, 5, 10].map(m => ({
    at: at(m), stage: 'author', waiting: 12, cap: 2, done: 0, refused: {}, waitMinutes: [1, 3, 9], // Source: R-TST36 synthetic pressure at author.start in graphs/policies/stage-slots.yaml.
  }));
  const { snapshot } = stageSlotsTick({ now: T + 10 * M, policy: parseStageSlotsPolicy(doc()),
    signalRows, prev: null, hosts: [], ghShareLeft: null });
  expect(snapshot.stages).toHaveProperty('author');
  expect(snapshot.stages).toMatchObject({ author: { wired: true, cap: 3, waitP50Min: 3 } }); // Source: R-TST36 author.start + step_up in graphs/policies/stage-slots.yaml and the middle fixture sample.
  for (const stage of Object.values(snapshot.stages)) expect(stage).toHaveProperty('waitP50Min');
});

describe('STAGE-SLOTS-TEST-CAP-FLOOR (12-09 08:32Z: test cap 1 · 3–6 pregates waiting · 4/50 lands/h · «그대로»)', () => {
  // the allocator's steps from cap 1 — the live floor (6 · LAND-30-RECEIPT-SUPPLY) is pinned in «the live file» above
  // 출처: R-TST36 장면 리터럴(독립 · 바닥 1 = 정책 기본값 «a queue always gets a slot» · 12-09 08:32Z cap 1 장면)
  const tp = { ...parseStageSlotsPolicy(doc()).stages.test!, floor: 1 };
  // The consumer read a stale snapshot and wrote its fallback room (10) as `cap` while the cap in force was 1.
  const row = (min: number, waiting: number, slots: number) => ({ at: new Date(T + min * M).toISOString(), stage: 'test', waiting, cap: slots, done: 0, refused: {} });
  const behind = { measured: 4, target: 50 };
  test('the live test policy steps up on any queue far behind the target', () => {
    expect(tp.behind.stepUpOnQueue).toBe(true);
  });
  test('queue 6 · cap 1 · 4/50 → the next tick raises the cap (denominator = the cap in force, not the consumer fallback 10)', () => {
    const sig = stageSignals([row(0, 3, 10), row(4, 6, 1), row(8, 6, 10), row(12, 6, 1)], 'test');
    const r = planStageCap({ now: T + 12 * M, stage: 'test', policy: tp, signals: sig, current: 1, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: behind });
    expect([r.cap, r.waitPerSlot, r.why.includes('슬롯 1 =')]).toEqual([3, 6, true]);
  });
  test('queue 3 at cap 4 (under 1 per slot) still steps up while far behind · on target it holds', () => {
    const sig = stageSignals([row(0, 3, 4), row(5, 3, 4), row(10, 3, 4)], 'test');
    const far = planStageCap({ now: T + 10 * M, stage: 'test', policy: tp, signals: sig, current: 4, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: behind });
    const ok = planStageCap({ now: T + 10 * M, stage: 'test', policy: tp, signals: sig, current: 4, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: { measured: 40, target: 50 } });
    expect([far.cap, ok.cap]).toEqual([6, 4]);
  });
  test('no flapping: inside the cooldown the cap holds · an empty queue holds · the lane opens hosts up to the cap', () => {
    const sig = stageSignals([row(0, 6, 3), row(5, 6, 3), row(10, 6, 3)], 'test');
    const cool = planStageCap({ now: T + 10 * M, stage: 'test', policy: tp, signals: sig, current: 3, lastChangeAt: T + 5 * M, laneRoom: 16, ghShareLeft: null, throughput: behind });
    const empty = planStageCap({ now: T + 10 * M, stage: 'test', policy: tp, signals: stageSignals([row(0, 0, 3), row(5, 0, 3), row(10, 0, 3)], 'test'), current: 3, lastChangeAt: null, laneRoom: 16, ghShareLeft: null, throughput: behind });
    expect([cool.cap, cool.blocked, empty.cap, empty.delta]).toEqual([3, 'cooldown', 3, 0]);
    const hosts: LaneHost[] = ['minih', 'minim5', 'msb1'].map((host) => ({ host, ok: true, why: '', capacity: null, active: 0 }));
    const lane = planRemoteLane({ hosts, need: 6, prevOpen: ['minih'], policy: tp.remoteLane! });
    expect([lane.open.map((o) => o.host), lane.room]).toEqual([['minih', 'minim5'], 8]);
  });
});

describe('LAND-STEP-UP-ON-QUEUE (12-10 20:42 KST: land cap 5 · 대기 9 · 4/50 lands/h · «그대로»)', () => {
  const lp = parseStageSlotsPolicy(doc()).stages.land!;
  const row = (min: number, waiting: number) => ({ at: new Date(T + min * M).toISOString(), stage: 'land', waiting, cap: 5, done: 0, refused: {} }); // 출처: R-TST36 장면 리터럴 — 12-10 20:42 KST land cap 5 · 대기 9/3/9 (guardian stage-slots.json)
  const behind = { measured: 4, target: 50 };
  test('the live land policy steps up on any queue far behind the target', () => {
    expect(lp.behind.stepUpOnQueue).toBe(true);
  });
  test('a swinging queue (9 → 3 → 9 at cap 5) far behind the target steps up · on target it holds', () => {
    const sig = stageSignals([row(0, 9), row(5, 3), row(10, 9)], 'land');
    const far = planStageCap({ now: T + 10 * M, stage: 'land', policy: lp, signals: sig, current: 5, lastChangeAt: null, laneRoom: 19, ghShareLeft: null, throughput: behind });
    const ok = planStageCap({ now: T + 10 * M, stage: 'land', policy: lp, signals: sig, current: 5, lastChangeAt: null, laneRoom: 19, ghShareLeft: null, throughput: { measured: 40, target: 50 } });
    expect(far.cap > 5).toBe(true); // 출처: R-TST36 같은 장면의 cap 5 — 상향이면 그보다 크다
    expect(ok.cap).toBe(5);
  });
  test('an empty queue in the window holds (no step on nothing)', () => {
    const sig = stageSignals([row(0, 9), row(5, 0), row(10, 9)], 'land');
    const r = planStageCap({ now: T + 10 * M, stage: 'land', policy: lp, signals: sig, current: 5, lastChangeAt: null, laneRoom: 19, ghShareLeft: null, throughput: behind });
    expect(r.cap).toBe(5);
  });
});

// REVIEW-CAP-ZERO-1209 (12-09 20:4x P0 · stage-slots review «리뷰 동시 0→0 [host-room] · 계정 여유 0(없음)» while the decision
// routed every PR to gemini-acp): both weighted halves blocked → the decision's fallback reviewers are the room.
describe('REVIEW-CAP-ZERO-1209 review room', () => {
  const mix = { terra: 50, 'claude-acp': 50, 'gemini-acp': 0 };
  test('weighted halves when one runs · the fallback order when none does · empty only when nothing can run', () => {
    expect(reviewRoomReviewers(['terra', 'gemini-acp'], mix)).toEqual(['terra']);
    expect(reviewRoomReviewers(['gemini-acp'], mix)).toEqual(['gemini-acp']);
    expect(reviewRoomReviewers(['gemini-acp', 'grok'], mix)).toEqual(['gemini-acp', 'grok']);
    expect(reviewRoomReviewers([], mix)).toEqual([]);
  });
  test('scene: the 20:4x live decision gives room 1 × per_reviewer_slots instead of 0', () => {
    const policy = parseStageSlotsPolicy(doc());
    const r = policy.stages.review!;
    const unblocked = reviewRoomReviewers(['gemini-acp'], mix);
    const snap = stageSlotsTick({ now: Date.parse('2026-12-09T11:45:00Z'), policy, signalRows: [], prev: null, hosts: [], ghShareLeft: 0.8, review: { unblocked } }).snapshot;
    const review = snap.stages.review as StageSlotsSnapshotReview | undefined;
    expect(review?.room).toBe(unblocked.length * (r.perReviewerSlots ?? 0));
    expect((review?.room ?? 0) > 0).toBe(true);
  });
});

// KNOB-FREEZE-HOST-LOSS (OP 12-14 14:4x «값 리터럴 금지»): 7 spot workers gave the pregate lane 32 slots of room and the literal test
// Demand mode replaces the pregate phase ceiling while preserving the registered per-host bound.
describe('pregate demand ceiling replaces the fixed desk knob', () => {
  const policy = parseStageSlotsPolicy(doc());
  const host = (h: string): LaneHost => ({ host: h, ok: true, why: 'ok', capacity: 4, active: 0 }); // 출처: R-TST36 장면 리터럴(slots_per_host 4 · graphs/policies/stage-slots.yaml test)
  const hosts = Array.from({ length: 8 }, (_, i) => host(`gate-${i}`));
  // a long sustained queue at the current cap 12 (the literal ceiling) — far behind the land target
  const rows = [0, 5, 10, 15].map((m) => testSignalOf({ waiting: 40, cap: 12, done: 1 }, new Date(T + m * M)));
  const prev = { at: new Date(T).toISOString(), stages: { test: { cap: 12, prev: 12, changedAt: new Date(T - 30 * M).toISOString(), lastGoodCap: 12 } } } as never;
  const tick = (ceilings?: Record<string, number>) => stageSlotsTick({ now: T + 15 * M, policy, signalRows: rows, prev, hosts: [], testHosts: hosts, ghShareLeft: 0.8,
    throughput: { lands_per_hour: { measured: 10, target: 50 } }, ...(ceilings ? { ceilings } : {}) });
  test('the shipped policy declares demand-derived capacity', () => {
    expect(policy.stages.test!.demandCeiling).toBe(true);
    expect(policy.stages.test!.ceilingKnob).toBeNull();
  });
  // Intentional semantic change: demand mode is bounded by host room, not the phase knob.
  test('fixed knob values do not cap demand mode', () => {
    const raised = tick().testPlan!.cap;
    expect(raised).toBe(20);
    expect(tick({ test: 12 }).testPlan!.cap).toBe(raised);
  });
  test('a knob value under the floor is also ignored in demand mode', () => {
    expect((tick({ test: 1 }).snapshot.stages.test as StageSlotsSnapshotStage).cap).toBe((tick().snapshot.stages.test as StageSlotsSnapshotStage).cap);
  });
});

describe('CHECK-PLACES-FOLLOW-THE-WINDOW (12-25 01:06 · 17 checks waited, 8 ran, 28 were allowed)', () => {
  const at = (min: number, waiting: number, running: number) => ({ at: T + min * M, stage: 'cheap-check' as const, waiting, running, cap: 28, done: 0, refused: {} });
  const desk = { ...parseStageSlotsPolicy(doc()).stages['cheap-check']!, ceiling: 28 };
  const plan = (rows: ReturnType<typeof at>[], over: { policy?: typeof desk; laneRoom?: number } = {}) => planStageCap({ now: rows.at(-1)!.at, stage: 'cheap-check', policy: desk,
    signals: rows, current: 24, lastChangeAt: null, laneRoom: 40, ghShareLeft: null, ...over });
  test('a quiet look does not take the places the last half hour needed', () => {
    expect(plan([at(0, 15, 26), at(20, 0, 5)]).cap).toBe(28);
    expect(plan([at(0, 5, 13), at(20, 0, 5)]).cap).toBe(18);
  });
  test('after the window has been quiet the places shrink', () => expect(plan([at(0, 15, 26), at(31, 0, 5)]).cap).toBe(5));
  test('a lower ceiling and less room bind at once', () => {
    expect(plan([at(0, 15, 26), at(20, 0, 5)], { policy: { ...desk, ceiling: 12 } }).cap).toBe(12);
    expect(plan([at(0, 15, 26), at(20, 0, 5)], { laneRoom: 9 }).cap).toBe(9);
  });
  test('a lane that is not on the desk follows the moment as before', () => {
    expect(plan([at(0, 15, 26), at(20, 0, 5)], { policy: { ...desk, demand: { ...desk.demand!, queue: 'fleet' } } }).cap).toBe(5);
  });
});

test('fleet queue counts unfinished adopted goals across reads and refuses a broken ledger', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-queue-'));
  try {
    const folder = join(dir, 'loop-agents', 'fleet-conductor');
    mkdirSync(folder, { recursive: true });
    const ledger = join(folder, 'ledger.json');
    writeFileSync(ledger, JSON.stringify({ goals: {}, batches: {
      active: { state: 'placed', goals: ['a', 'b'], adopted: { at: new Date(T).toISOString() } },
      ended: { state: 'placed', goals: ['c'], adopted: { endedAt: new Date(T).toISOString() } },
    } }));
    const policy = parseStageSlotsPolicy(doc());
    const running = () => queueSignals(dir, T, policy, null).find(s => s.stage === 'fleet-impl')?.running;
    expect([running(), running()]).toEqual([2, 2]);
    writeFileSync(ledger, '{');
    expect(() => running()).toThrow('could not read fleet ledger');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fleet occupancy readers ignore ended, unread, shipping, and split-pending batches consistently', () => {
  const running = fleetInflight({ batches: {
    open: { state: 'placed', host: 'h', goals: ['a'], adopted: { at: new Date(T).toISOString() } },
    ended: { state: 'placed', host: 'h', goals: ['b'], adopted: { endedAt: new Date(T).toISOString() } },
    unread: { state: 'placed', host: 'h', goals: ['c'], unread: true },
    shipping: { state: 'placed', host: 'h', goals: ['d'], shipping: true },
    split: { state: 'placed', host: 'h', goals: ['e'], splitPending: true },
  }, lent: {} } as never);
  expect(running.get('h')?.length).toBe(1);
});

test('fleet queue excludes real unread and split-pending ledger records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-queue-records-'));
  try {
    const folder = join(dir, 'loop-agents', 'fleet-conductor');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'ledger.json'), JSON.stringify({ goals: {}, batches: {
      open: { state: 'placed', goals: ['a'], adopted: { at: new Date(T).toISOString() } },
      unread: { state: 'placed', goals: ['b'], unread: { since: new Date(T).toISOString(), times: 1, why: 'unavailable' } },
      split: { state: 'placed', goals: ['c'], splitPending: 'answer' },
      shipping: { state: 'placed', goals: ['d'], shipping: true },
    } }));
    const running = queueSignals(dir, T, parseStageSlotsPolicy(doc()), null).find(s => s.stage === 'fleet-impl')?.running;
    expect(running).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('DEMAND-COOLDOWN-BEFORE-DEMAND (fleet-impl policy · continuous ticks)', () => {
  const policy = parseStageSlotsPolicy(doc());
  const fleet = policy.stages['fleet-impl']!;
  const cheap = policy.stages['cheap-check']!;
  const row = (stage: 'fleet-impl' | 'cheap-check', at: number, waiting: number, running = 0) => ({
    at: new Date(at).toISOString(), stage, waiting, running, cap: 8, done: 0, refused: {},
  });
  const plan = (stage: 'fleet-impl' | 'cheap-check', at: number, current: number | null, changedAt: number | null, waiting: number, running = 0) => planStageCap({
    now: at, stage, policy: stage === 'fleet-impl' ? fleet : cheap, signals: stageSignals([row(stage, at, waiting, running)], stage),
    current, lastChangeAt: changedAt, laneRoom: 20, ghShareLeft: null,
  });

  test('reads fleet-impl cooldown_min 20 and holds then resizes on consecutive ticks', () => {
    expect(fleet.cooldownMin).toBe(20);
    const first = plan('fleet-impl', T, null, null, 3, 5);
    const held = plan('fleet-impl', T + 5 * M, first.cap, T, 0);
    const moved = plan('fleet-impl', T + 20 * M, first.cap, T, 0);
    expect([first.cap, first.blocked, held.cap, held.blocked, moved.cap, moved.blocked]).toEqual([8, undefined, 8, 'cooldown', 1, undefined]);
  });

  test('every demand lane checks cooldown before applying a new demand cap', () => {
    const first = plan('cheap-check', T, null, null, 4);
    const held = plan('cheap-check', T + 5 * M, first.cap, T, 0);
    expect([first.cap, held.cap, held.blocked]).toEqual([4, 4, 'cooldown']);
  });

  test('demand above the ceiling does not falsely report a cooldown at the ceiling', () => {
    const at = T + 5 * M;
    const result = planStageCap({ now: at, stage: 'fleet-impl', policy: { ...fleet, ceiling: 8 },
      signals: stageSignals([row('fleet-impl', at, 20)], 'fleet-impl'), current: 8, lastChangeAt: T,
      laneRoom: 20, ghShareLeft: null });
    expect([result.cap, result.delta, result.blocked]).toEqual([8, 0, undefined]);
  });
});
