import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  batchHealLoopAlert,
  createEmptyResAlertBatchState,
  flushExpiredResAlertBatches,
  ingestResLoopRedAlert,
  loadResAlertBatchState,
  loadResLoopAlertBatchPolicy,
  resolveResLoopAlert,
  saveResAlertBatchState,
} from './alert-batch.js';

const BASE_NOW_MS = 1_800_000_000_000;
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempStatePath(): string {
  const d = mkdtempSync(join(tmpdir(), 'res-alert-batch-'));
  dirs.push(d);
  return join(d, 'alert-batch-state.json');
}

describe('RES-LOOP-ALERT-BATCH', () => {
  test('heal-loop retries failed delivery and renews at the first delivery boundary', () => {
    const root = mkdtempSync(join(tmpdir(), 'heal-alert-batch-'));
    dirs.push(root);
    const alert = { loopId: 'heal-loop', alertKey: 'probe unavailable', summary: 'probe failed' };
    const deliveries: number[] = [];
    const clock = spyOn(Date, 'now').mockReturnValue(BASE_NOW_MS);
    const deliverAt = (atMs: number) => {
      clock.mockReturnValue(atMs);
      return batchHealLoopAlert(root, alert, () => { deliveries.push(atMs); });
    };

    try {
      expect(() => batchHealLoopAlert(root, alert, () => { throw new Error('mailbox unavailable'); }))
        .toThrow('mailbox unavailable');
      expect(deliverAt(BASE_NOW_MS).reason).toBe('first_occurrence');
      expect(deliverAt(BASE_NOW_MS + 1_799_999).reason).toBe('within_batch_window');
      expect(deliverAt(BASE_NOW_MS + 1_800_000).reason).toBe('first_occurrence');
      expect(deliveries).toEqual([BASE_NOW_MS, BASE_NOW_MS + 1_800_000]);
    } finally {
      clock.mockRestore();
    }
  });

  test('shared RES state updates an existing file in place and retains its permissions', () => {
    const statePath = tempStatePath();
    writeFileSync(statePath, '{}');
    chmodSync(statePath, 0o640);
    const before = statSync(statePath);
    saveResAlertBatchState(statePath, { schema: 1, buckets: {} });
    const after = statSync(statePath);
    expect(after.ino).toBe(before.ino);
    expect(after.mode & 0o777).toBe(0o640);
    expect(loadResAlertBatchState(statePath)).toEqual({ schema: 1, buckets: {} });
  });

  test('loads declarative 30-minute batch policy cleanly', () => {
    const policy = loadResLoopAlertBatchPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.batchWindowMs).toBe(1_800_000);
    expect(policy.emitFirstOccurrenceImmediately).toBe(true);
    expect(policy.p0ImmediateBypass).toBe(true);
  });

  test('emits first RED immediately, buffers repeats within 30m, flushes one consolidated digest, and bypasses P0 immediately', () => {
    const policy = loadResLoopAlertBatchPolicy();
    const statePath = tempStatePath();
    let state = createEmptyResAlertBatchState(policy);

    // 1st occurrence fires immediately
    const d1 = ingestResLoopRedAlert(
      state,
      {
        loopId: 'review-chain',
        alertKey: 'slot-starved',
        priority: 'P1',
        summary: 'worker slot pool exhausted',
        ref: 'pr:41001',
        atMs: BASE_NOW_MS,
      },
      { policy },
    );
    expect(d1.action).toBe('emit_immediate');
    expect(d1.reason).toBe('first_occurrence');
    state = d1.nextState;

    // 2nd & 3rd repeats within 30m are buffered
    const d2 = ingestResLoopRedAlert(
      state,
      {
        loopId: 'review-chain',
        alertKey: 'slot-starved',
        priority: 'P1',
        summary: 'worker slot pool still exhausted',
        ref: 'pr:41002',
        atMs: BASE_NOW_MS + 300_000,
      },
      { policy },
    );
    expect(d2.action).toBe('buffered_repeat');
    expect(d2.suppressedCount).toBe(1);
    state = d2.nextState;

    const d3 = ingestResLoopRedAlert(
      state,
      {
        loopId: 'review-chain',
        alertKey: 'slot-starved',
        priority: 'P1',
        summary: 'worker slot pool still exhausted (3rd tick)',
        ref: 'pr:41003',
        atMs: BASE_NOW_MS + 600_000,
      },
      { policy },
    );
    expect(d3.action).toBe('buffered_repeat');
    expect(d3.suppressedCount).toBe(2);
    state = d3.nextState;

    // Persist and reload across simulated restart
    saveResAlertBatchState(statePath, state);
    state = loadResAlertBatchState(statePath, policy);

    // P0 bypasses batching immediately
    const p0 = ingestResLoopRedAlert(
      state,
      {
        loopId: 'a88-watchdog',
        alertKey: 'disk-full',
        priority: 'P0',
        summary: 'root volume at 99%',
        atMs: BASE_NOW_MS + 700_000,
      },
      { policy },
    );
    expect(p0.action).toBe('emit_immediate');
    expect(p0.reason).toBe('p0_bypass');
    state = p0.nextState;

    // Before 30m window ends -> nothing flushed
    const earlyFlush = flushExpiredResAlertBatches(state, BASE_NOW_MS + 1_000_000, { policy });
    expect(earlyFlush.items.length).toBe(0);
    state = earlyFlush.nextState;

    // At 30m -> consolidated single digest emitted
    const digest = flushExpiredResAlertBatches(
      state,
      BASE_NOW_MS + policy.batchWindowMs,
      { policy },
    );
    expect(digest.windowMinutes).toBe(30);
    expect(digest.items.length).toBe(1);
    expect(digest.totalSuppressedRepeats).toBe(2);
    expect(digest.items[0]?.refs).toEqual(['pr:41001', 'pr:41002', 'pr:41003']);
    expect(digest.markdown).toContain('30m digest');
    expect(digest.markdown).toContain('review-chain/slot-starved: ×2 repeated');

    // Resolve clears active bucket cleanly
    const d4 = ingestResLoopRedAlert(
      digest.nextState,
      {
        loopId: 'a88-watchdog',
        alertKey: 'quota-low',
        priority: 'P2',
        summary: 'quota warning',
        atMs: BASE_NOW_MS + policy.batchWindowMs + 1_000,
      },
      { policy },
    );
    const resolved = resolveResLoopAlert(d4.nextState, 'a88-watchdog', 'quota-low');
    expect(resolved.resolved).toBe(true);
    expect(Object.keys(resolved.nextState.buckets).length).toBe(0);
  });
});
