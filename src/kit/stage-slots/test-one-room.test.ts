import { expect, test } from 'bun:test';
import { liveStageSlotsPolicy, withGuardianHeadroom } from './live.js';
import { hostRoom } from './remote-lane.js';
import { stageSlotsTick, testSignalOf } from './index.js';
import { laneRoomByHost } from '../gate-desk/live.js';

test('ONE-ROOM shortage reports host-room instead of the demand ceiling', () => {
  const now = Date.parse('2026-12-15T02:32:00Z');
  const policy = withGuardianHeadroom(liveStageSlotsPolicy(), () => 0.8, () => 1);
  const hosts = ['a', 'b'].map(host => ({ host, ok: true, why: '', capacity: null, active: 0, ncpu: 5, load1: 1 }));
  const priorCapacity = 8;
  const queuedDemand = 20;
  const signalRows = [testSignalOf({
    waiting: 22,
    cap: priorCapacity,
    done: 1,
  }, new Date(now))];
  const prev = { at: new Date(now).toISOString(), stages: { test: {
    cap: priorCapacity,
    prev: priorCapacity,
    changedAt: new Date(now - 60 * 60_000).toISOString(),
    lastGoodCap: priorCapacity,
  } } } as never;
  const tick = stageSlotsTick({ now, policy, signalRows, prev, hosts, testHosts: hosts, ghShareLeft: 1,
    demand: { test: { need: 12,
      ceilingSlots: queuedDemand,
      source: 'desk', ageMin: 0 } } });
  expect([tick.testPlan?.cap, tick.testPlan?.blocked]).toEqual([8, 'host-room']);
});

test('ONE-ROOM host-specific overload line agrees with the desk', () => {
  const policy = withGuardianHeadroom(liveStageSlotsPolicy(), () => 0.8, () => 1);
  const host = { host: 'a', ok: true, why: '', capacity: null, active: 0, ncpu: 10, load1: 11, overloadLine: 1.2 };
  const desk = laneRoomByHost([host], 0.8, 1, () => 100, () => ({ guardian: { capacity: { load_line: 1.2 } } }));
  expect(desk.map(row => row.free)).toEqual([8]);
  expect(hostRoom(host, policy.stages.test!.remoteLane!)).toBe(8);
  const lower = { ...host, load1: 8, overloadLine: 0.7 };
  expect(hostRoom(lower, policy.stages.test!.remoteLane!)).toBe(0);
  expect(laneRoomByHost([lower], 0.8, 1, () => 100, () => ({ guardian: { capacity: { load_line: 0.7 } } }))).toEqual([]);
});

test('ONE-ROOM test lane measures capacity rather than a fixed four per host', () => {
  const policy = withGuardianHeadroom(liveStageSlotsPolicy(), () => 0.8, () => 1);
  const lane = policy.stages.test!.remoteLane!;
  expect(lane.roomBasis).toBe('capacity');
  expect(lane.headroom).toBe(0.8);
  expect(lane.overloadLine).toBe(1);
  const host = { host: 'a', ok: true, why: '', capacity: null, active: 0, ncpu: 18, load1: 10.8 };
  expect(hostRoom(host, lane)).toBe(14);
  expect(hostRoom({ ...host, load1: 19 }, lane)).toBe(0);
  expect(hostRoom({ ...host, load1: null }, lane)).toBe(4);
});
