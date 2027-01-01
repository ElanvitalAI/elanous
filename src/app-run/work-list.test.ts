import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAppWorkList } from './work-list.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), 'work-list-test-'));
  tempDirs.push(dir);
  return join(dir, 'work-list.db');
}

test('processes one row at a time, expires unfinished claims, deduplicates, and sets aside repeated failures', () => {
  const dbPath = makeDb();
  let clock = 100;
  const list = openAppWorkList({
    dbPath,
    ownerId: 'owner-1',
    appSlug: 'bookings',
    defaultLeaseMs: 1_000,
    defaultMaxAttempts: 3,
    now: () => clock,
  });

  const first = list.enqueue('send-mail', { bookingId: 12 }, { idempotencyKey: 'booking:12' });
  clock = 110;
  const dup = list.enqueue('send-mail', { bookingId: 12 }, { idempotencyKey: 'booking:12' });
  expect(dup.id).toBe(first.id);

  clock = 120;
  const second = list.enqueue('send-mail', { bookingId: 13 }, { idempotencyKey: 'booking:13' });
  expect(list.counts()).toEqual({ remaining: 2, failed: 0, pending: 2, claimed: 0, done: 0 });

  // Claim one row at a time
  const claimed1 = list.claimNext('w1', { now: 200 });
  expect(claimed1?.id).toBe(first.id);
  expect(claimed1?.attempts).toBe(1);

  // Worker 1 crashes before completing; before expiry it stays claimed, second worker gets second row
  const claimed2 = list.claimNext('w2', { now: 300 });
  expect(claimed2?.id).toBe(second.id);

  // After expiry, first row is reclaimed and completed
  const reclaimed1 = list.claimNext('w2', { now: 1_500 });
  expect(reclaimed1?.id).toBe(first.id);
  expect(reclaimed1?.attempts).toBe(2);
  expect(list.isDone('booking:12')).toBe(false);
  expect(list.markDone(first.id, 'w1')).toBe(false);
  expect(list.markDone(first.id, 'w2')).toBe(true);
  expect(list.isDone('booking:12')).toBe(true);

  // Second row fails 3 times total (1st claim expired, 2nd & 3rd failed) and is set aside as failed
  const r2a = list.claimNext('w2', { now: 1_600 });
  expect(r2a?.id).toBe(second.id);
  expect(list.markFailed(second.id, 'smtp down', { workerId: 'w2', now: 1_610 })).toBe('pending');
  const r2b = list.claimNext('w2', { now: 1_700 });
  expect(r2b?.id).toBe(second.id);
  expect(list.markFailed(second.id, 'smtp still down', { workerId: 'w2', now: 1_710 })).toBe('failed');

  clock = 1_720;
  expect(list.counts()).toEqual({ remaining: 0, failed: 1, pending: 0, claimed: 0, done: 1 });
  expect(list.listFailed().map(item => item.id)).toEqual([second.id]);
  expect(list.claimNext('w2', { now: 1_800 })).toBeNull();
  list.close();

  // Different owner or app is refused on the same database
  expect(() => openAppWorkList({ dbPath, ownerId: 'owner-2', appSlug: 'bookings' })).toThrow('different owner or app');
});

test('rejects stale completion and failure after a lease is reclaimed', () => {
  const dbPath = makeDb();
  const list = openAppWorkList({
    dbPath,
    ownerId: 'owner-1',
    appSlug: 'bookings',
    // source: #65452 — a short lease makes the ownership boundary deterministic.
    defaultLeaseMs: 100,
    // source: #65452 — this row must still be retryable after the stale failure.
    defaultMaxAttempts: 2,
    now: () => clock,
  });
  let clock = 0;
  try {
    const row = list.enqueue('send-mail', { bookingId: 14 });
    expect(list.claimNext('old-worker', { now: 0 })?.id).toBe(row.id);

    clock = 100;
    expect(list.markDone(row.id, 'old-worker')).toBe(false);
    expect(list.get(row.id)?.status).toBe('pending');

    expect(list.claimNext('new-worker', { now: 100 })?.id).toBe(row.id);
    expect(list.markFailed(row.id, 'late failure', { workerId: 'old-worker', now: 150 })).toBe('pending');
    expect(list.get(row.id)?.status).toBe('claimed');
    expect(list.markDone(row.id, 'new-worker')).toBe(true);
  } finally {
    list.close();
  }
});
