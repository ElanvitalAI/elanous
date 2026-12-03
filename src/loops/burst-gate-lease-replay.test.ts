import { describe, expect, test } from 'bun:test';
import { DEFAULT_BURST_CONFIG, type ScaleInput } from './op-pulse-burst.js';
import { GateLeaseReplay } from './burst-gate-lease-replay.js';

const now = new Date('2026-11-26T10:00:00Z');
// 출처: #40456 합성 리플레이 fixture — 예산 100달러와 잔여 4시간은 정책 상한이 아닌 테스트 입력이다.
const input = (at = now): ScaleInput => ({ levels: {}, lastChangeAt: {}, pressures: [{ lane: 'pregate', pressure: 3, why: 'replay queue' }], forecastMisses: true, now: at, config: DEFAULT_BURST_CONFIG, spentUsd: 0, budgetUsd: 100, cloudApprovedUsd: 0, hoursLeft: 4 });
const size = { ramGiBPerSlot: 16, cpuPerSlot: 4, ttlMin: 10 };
const hosts = [{ id: 'synthetic-a', ramGiB: 32, cpu: 8 }];
describe('gate capacity lease replay', () => {
  test('planner requests size, resource grants one slot, no double assignment; expiry returns capacity', () => {
    const world = new GateLeaseReplay(hosts);
    const first = world.tick(input(), size);
    expect(first).toMatchObject({ outcome: 'granted', slots: 1, request: { ramGiB: 16, cpu: 4, count: 1, ttlMin: 10 }, lease: { host: 'synthetic-a' } });
    expect(world.tick(input(), size)).toMatchObject({ outcome: 'refused', slots: 1 });
    const expired = world.tick(input(new Date(now.getTime() + 600_000)), size);
    expect(expired).toMatchObject({ outcome: 'granted', slots: 1 });
  });
  test('no capacity, no pressure and invalid sizes cannot expand', () => {
    expect(new GateLeaseReplay([]).tick(input(), size)).toMatchObject({ outcome: 'refused', slots: 0 });
    expect(new GateLeaseReplay(hosts).tick({ ...input(), pressures: [] }, size)).toEqual({ outcome: 'no-increase', slots: 0 });
    expect(() => new GateLeaseReplay(hosts).tick(input(), { ...size, ttlMin: 0 })).toThrow();
  });
  test('invalid tick does not expire an existing lease', () => {
    const world = new GateLeaseReplay(hosts);
    const granted = world.tick(input(), size);
    if (granted.outcome !== 'granted') throw Error('expected grant');
    expect(() => world.tick(input(new Date(now.getTime() + 600_000)), { ...size, ttlMin: 0 })).toThrow();
    expect(world.release(granted.lease.id)).toBe(true);
    expect(() => world.tick(input(new Date(NaN)), size)).toThrow();
  });
  test('refusal, grant, and expiry preserve each waiting item in order until dispatch', () => {
    const world = new GateLeaseReplay(hosts, ['job-a', 'job-b', 'job-c']);
    expect(world.tick(input(), size).outcome).toBe('granted');
    expect(world.waitingItems()).toEqual(['job-a', 'job-b', 'job-c']);
    expect(world.tick(input(), size).outcome).toBe('refused');
    expect(world.waitingItems()).toEqual(['job-a', 'job-b', 'job-c']);
    expect(world.activeSlots(new Date(now.getTime() + 600_000))).toBe(0);
    expect(world.waitingItems()).toEqual(['job-a', 'job-b', 'job-c']);
    expect(world.dispatch()).toBe('job-a');
    expect(world.waitingItems()).toEqual(['job-b', 'job-c']);
  });
  test('release exact lease restores simulated host and slot', () => {
    const world = new GateLeaseReplay(hosts);
    const r = world.tick(input(), size);
    if (r.outcome !== 'granted') throw Error('expected grant');
    expect(world.release('other')).toBe(false);
    expect(world.release(r.lease.id)).toBe(true);
    expect(world.tick(input(), size)).toMatchObject({ outcome: 'granted', slots: 1 });
  });
});
