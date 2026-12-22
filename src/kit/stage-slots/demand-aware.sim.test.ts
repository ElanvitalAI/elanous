// GUARDIAN-SLOT-STALE-GH-BUDGET ⊕ GUARDIAN-DEMAND-AWARE sim — fake clock, the shipped stage-slots.yaml ⊕ gh-governor.yaml, real fold.
// S: 12-18 13:54 KST land cap 1 «[gh-budget] 남은 몫 12%» (lane 1056/1200 · global 2216/4000 · GitHub 4285/5000) · test cap 6 «[floor]»
//    with 22–25 pregates waiting, host room 22 and the gate desk writing «cap-bound · raise the stage-slots cap, not hosts» for an hour.
// Scenes (no mail anywhere — the ledgers alone):
//   GH-BORROW   the land lane's share is read against its wall in force (literal ⊕ measured global headroom) → not blocked
//   GH-RETURN   the global fills → gh-budget holds · the next tick after it drains → the land cap steps up (the bound re-read each tick)
//   DESK        a fresh desk cap-bound row (need 7) lifts the test cap 6 → 13 (host-room ceiling) in one tick · a stale row (20 min) is no demand
//   TC-TABLE    a red row of TC's stage table (stage-capacity-desired@1 · pregate queue 25 · need 4) lifts the test cap by ⌈21 ÷ 2⌉
//   AGE         a bound held tick after tick carries its blockedSince (KPI «근거 나이») · it clears when the bound lifts
// No shadow mode.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { ghGovernorPolicyPath, laneCapNow, parseGhGovernorPolicy } from '../gh-governor/index.js';
import { stageDemandOf, stageSlotsTick, type LaneHost } from './index.js';
import { liveStageSlotsPolicy } from './live.js';

const P = liveStageSlotsPolicy();
const G = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
const T0 = Date.parse('2026-12-18T04:54:00.000Z');
const MIN = 60_000; // 출처: #47920 장면 리터럴(12-18 13:54 KST 실측)
const hosts: LaneHost[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(host => ({ host, ok: true, why: 'ok', capacity: null, active: 0, ncpu: 16, load1: 1 }));
const testRows = (at: number, waiting: number, cap: number) => [0, 5, 10].map(m => ({ at: new Date(at - (10 - m) * MIN).toISOString(), stage: 'test', waiting, cap, done: 1, refused: {} }));
const landRows = (at: number, waiting: number, cap: number) => [0, 5, 10].map(m => ({ at: new Date(at - (10 - m) * MIN).toISOString(), stage: 'land', waiting, cap, done: 0, refused: {} }));
const prevSnap = (stage: string, cap: number, extra: Record<string, unknown> = {}) => ({ at: new Date(T0 - 5 * MIN).toISOString(), line: '', stages: { [stage]: { cap, prev: cap, changedAt: new Date(T0 - 60 * MIN).toISOString(), lastGoodCap: cap, blocked: null, ...extra } } });
const landShare = (laneUsed: number, globalUsed: number) => { const wall = laneCapNow(G, G.lanes.find(l => l.name === 'land-graph')!, { global: globalUsed }); return Math.max(0, 1 - laneUsed / wall.cap); };
const desk = (at: number, capBound: boolean) => ({ at: new Date(at).toISOString(), lanes: [
  { lane: 'pregate', queued: 23, room: 2, needSlots: 7, over: true, capBound, action: 'over · cap-bound (cap room 2 ≤ host room 18) · raise the stage-slots cap, not hosts' },
  { lane: 'pregate', jobKind: 'pregate-light', queued: 23, room: 2, needSlots: 7, over: true, action: 'over' }] });

describe('GUARDIAN-SLOT-STALE-GH-BUDGET ⊕ GUARDIAN-DEMAND-AWARE', () => {
  test('GH-BORROW: lane 1056/1200 with the global at 2216/4000 → share of the wall in force, not of the literal', () => {
    expect(Math.round((1 - 1056 / 1200) * 100)).toBe(12);                        // the 12-18 reading (blocked under 20 %)
    expect(Math.round(landShare(1056, 2216) * 100)).toBe(47);                    // wall 1200 + (4000 − 2216 − 1000) = 1984
    const r = stageSlotsTick({ now: T0, policy: P, signalRows: landRows(T0, 6, 1), prev: prevSnap('land', 1), hosts, ghShareLeft: landShare(1056, 2216) });
    expect([r.plan!.cap > 1, r.plan!.blocked ?? null]).toEqual([true, null]); // 출처: #47920 장면 리터럴(12-18 13:54 KST 실측)
  });

  test('GH-RETURN: global full → gh-budget hold · next tick drained → steps up', () => {
    const full = stageSlotsTick({ now: T0, policy: P, signalRows: landRows(T0, 6, 1), prev: prevSnap('land', 1), hosts, ghShareLeft: landShare(1150, 3900) });
    expect([full.plan!.cap, full.plan!.blocked]).toEqual([1, 'gh-budget']);
    const t1 = T0 + 5 * MIN;
    const back = stageSlotsTick({ now: t1, policy: P, signalRows: landRows(t1, 6, 1), prev: full.snapshot, hosts, ghShareLeft: landShare(900, 2000) });
    expect([back.plan!.cap > 1, back.plan!.blocked ?? null]).toEqual([true, null]); // 출처: #47920 장면 리터럴(12-18 13:54 KST 실측)
  });

  test('DESK: a fresh cap-bound row lifts the test cap in one tick · a stale one is no demand', () => {
    const demand = stageDemandOf({ now: T0, policy: P, deskScale: desk(T0 - MIN, true), stageTable: null });
    expect(demand.test).toEqual({ need: 7, source: 'GATE-DESK cap-bound(줄 23 · room 2)', ageMin: 1 });
    const r = stageSlotsTick({ now: T0, policy: P, signalRows: testRows(T0, 22, 6), prev: prevSnap('test', 6), hosts, testHosts: hosts, ghShareLeft: null, demand });
    // Demand mode permits the full +7 request beyond the old literal ceiling of 12.
    expect([r.testPlan!.cap, r.testPlan!.why.includes('수요 GATE-DESK cap-bound')]).toEqual([13, true]);
    expect(stageDemandOf({ now: T0, policy: P, deskScale: desk(T0 - 20 * MIN, true), stageTable: null }).test).toBeUndefined();
    expect(stageDemandOf({ now: T0, policy: P, deskScale: desk(T0 - MIN, false), stageTable: null }).test).toBeUndefined();
  });

  test('TC-TABLE: a red stage row (pregate → test) is demand · green rows and other schemas are not', () => {
    const table = { schema: 'stage-capacity-desired@1', at: new Date(T0 - 2 * MIN).toISOString(), stages: [
      { id: 'pregate', doctorStage: 'test', red: true, queue: 25, queueNeed: 4 },
      { id: 'review', doctorStage: 'review', red: false, queue: 2, queueNeed: 4 },
      { id: 'hands', doctorStage: 'supply', red: true, queue: 9, queueNeed: 1 }] };
    const d = stageDemandOf({ now: T0, policy: P, deskScale: null, stageTable: table });
    expect(d).toEqual({ test: { need: Math.ceil(21 / P.stages.test!.waitPerSlotUp), source: 'TC 단계 표 pregate 빨강(줄 25)', ageMin: 2 } });
    expect(stageDemandOf({ now: T0, policy: P, deskScale: null, stageTable: { ...table, schema: 'other@1' } })).toEqual({});
  });

  test('AGE: the same bound carries blockedSince · lifting it clears the age', () => {
    const a = stageSlotsTick({ now: T0, policy: P, signalRows: landRows(T0, 6, 1), prev: prevSnap('land', 1), hosts, ghShareLeft: 0.05 });
    const t1 = T0 + 20 * MIN;
    const b = stageSlotsTick({ now: t1, policy: P, signalRows: landRows(t1, 6, 1), prev: a.snapshot, hosts, ghShareLeft: 0.05 });
    const land = (s: typeof b.snapshot) => s.stages.land as { blockedSince?: string | null; blockedMin?: number | null };
    expect([land(b.snapshot).blockedSince, land(b.snapshot).blockedMin]).toEqual([new Date(T0).toISOString(), 20]);
    expect(b.snapshot.line).toContain('land:gh-budget 20분');
    const t2 = t1 + 5 * MIN;
    const c = stageSlotsTick({ now: t2, policy: P, signalRows: landRows(t2, 6, 1), prev: b.snapshot, hosts, ghShareLeft: 0.9 });
    expect([land(c.snapshot).blockedSince, c.snapshot.line.includes('land:gh-budget')]).toEqual([null, false]);
  });
});
