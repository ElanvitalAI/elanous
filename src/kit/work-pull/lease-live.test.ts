// PIN-LIVENESS-ONE — liveWriter's lease judged by kit/pin-liveness (cellLeaseSpec · deadlineRule strict). Literal boundaries
// (rule 11): lease 30 min · live while idle ≤ 30 min · dead 1 ms after · no counted evidence = dead · NaN now = dead.
import { describe, expect, test } from 'bun:test';
import { claimUntilMs, leaseLive, legacyPullPolicy, liveWriter, type PullPolicy } from './index.js';

const T = Date.parse('2026-12-01T00:00:00.000Z');
const MIN = 60_000; // 출처: #41199 — ms per minute (writer.lease_min unit)
const policy: PullPolicy = { ...legacyPullPolicy(), writerLeaseMin: 30, progress: ['claim', 'cell-change', 'activity'] };
const cell = (at: number, o: { updatedAt?: string; updatedBy?: string; writerAt?: string } = {}) =>
  ({ status: 'yellow', updatedAt: o.updatedAt ?? new Date(at).toISOString(), ...(o.updatedBy ? { updatedBy: o.updatedBy } : {}),
    writer: { seat: 'hand-w', at: o.writerAt ?? new Date(at).toISOString() } });

describe('liveWriter lease boundary (kit/pin-liveness)', () => {
  test('exactly at the lease = live · 1 ms before = live · 1 ms after = dead', () => {
    expect(liveWriter(cell(T), { nowMs: T + 30 * MIN }, policy)).toBe('HAND-W');
    expect(liveWriter(cell(T), { nowMs: T + 30 * MIN - 1 }, policy)).toBe('HAND-W');
    expect(liveWriter(cell(T), { nowMs: T + 30 * MIN + 1 }, policy)).toBeUndefined();
  });
  test('no readable evidence = not live · NaN now = not live · a future stamp = live', () => {
    expect(liveWriter(cell(T, { updatedAt: 'garbage', writerAt: 'garbage' }), { nowMs: T }, policy)).toBeUndefined();
    expect(liveWriter(cell(T), { nowMs: Number.NaN }, policy)).toBeUndefined();
    expect(liveWriter(cell(T), { nowMs: Number.POSITIVE_INFINITY }, policy)).toBeUndefined();
    expect(liveWriter(cell(T + 10 * MIN), { nowMs: T }, policy)).toBe('HAND-W');
  });
  test('only the signals the policy counts are evidence · another hand\'s cell change is not the writer\'s', () => {
    const old = cell(T - 60 * MIN);
    expect(liveWriter(old, { nowMs: T, prUpdatedMs: T }, policy)).toBeUndefined();
    expect(liveWriter(old, { nowMs: T, prUpdatedMs: T }, { ...policy, progress: [...policy.progress, 'pr-update'] })).toBe('HAND-W');
    expect(liveWriter(old, { nowMs: T, activityMs: T - 30 * MIN }, policy)).toBe('HAND-W');
    expect(liveWriter(old, { nowMs: T, activityMs: T - 30 * MIN }, { ...policy, progress: ['claim'] })).toBeUndefined();
    expect(liveWriter(cell(T - 60 * MIN, { updatedAt: new Date(T).toISOString(), updatedBy: 'HAND-X' }), { nowMs: T }, policy)).toBeUndefined();
    expect(liveWriter(cell(T - 60 * MIN, { updatedAt: new Date(T).toISOString(), updatedBy: 'hand-w' }), { nowMs: T }, policy)).toBe('HAND-W');
  });
  test('leaseLive ≡ the previous arithmetic (claimUntilMs ≥ now) on a grid of offsets', () => {
    const offsets = [-1, 0, 1, 29 * MIN, 30 * MIN - 1, 30 * MIN, 30 * MIN + 1, 31 * MIN, 1e9];
    for (const d of offsets) for (const sig of [{ claim: T }, { claim: T - 5 * MIN, activity: T }, { 'cell-change': T, 'pr-update': T + 99 * MIN }]) {
      expect(leaseLive('HAND-W', sig, T + d, policy)).toBe(claimUntilMs(sig, policy) >= T + d);
    }
    // non-finite now keeps the previous arithmetic byte for byte
    expect(leaseLive('HAND-W', { claim: T }, Number.NEGATIVE_INFINITY, policy)).toBe(true);
    expect(leaseLive('HAND-W', { claim: T }, Number.NaN, policy)).toBe(false);
  });
});
