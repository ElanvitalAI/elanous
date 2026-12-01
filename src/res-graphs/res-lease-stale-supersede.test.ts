import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  adoptLease,
  dueLeases,
  expireStaleRequestedLeases,
  isLeaseExpired,
  isLeaseLiveAt,
  liveLease,
  loadLeases,
  markRequesterDone,
  requestLease,
  saveLeases,
  writeBoard,
  type Lease,
} from './burst.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'res-lease-stale-'));
  temps.push(dir);
  return dir;
}

describe('RES-LEASE-STALE-SUPERSEDE', () => {
  test('stale requested lease (3 days old, never activated) auto-expires past TTL and is superseded immediately by a new start', () => {
    const root = makeRoot();
    const oldTime = new Date('2026-11-28T05:00:00Z');
    const now = new Date('2026-12-01T05:45:00Z');

    const oldLease = requestLease(root, { host: 'cloud-a', ttlMin: 60, reason: 'old-req', requester: 'OP' }, oldTime);
    expect(isLeaseExpired(oldLease, now)).toBe(true);
    expect(isLeaseLiveAt(oldLease, now)).toBe(false);
    expect(liveLease(loadLeases(root), 'cloud-a', now)).toBeUndefined();

    // Starting a new lease on the same host immediately supersedes the stale requested lease (no "already has lease" throw)
    const fresh = requestLease(root, { host: 'cloud-a', ttlMin: 120, reason: 'fresh-start', requester: 'OP' }, now);
    expect(fresh.state).toBe('requested');
    expect(fresh.host).toBe('cloud-a');
    expect(fresh.id).not.toBe(oldLease.id);

    const all = loadLeases(root);
    expect(all.find(l => l.id === oldLease.id)?.state).toBe('stopped');
    expect(all.filter(l => isLeaseLiveAt(l, now)).map(l => l.id)).toEqual([fresh.id]);
    const receipts = readFileSync(join(root, 'receipts.jsonl'), 'utf8');
    expect(receipts).toContain('"kind":"lease-expired"');
  });

  test('unactivated fresh requested lease on the same host is superseded immediately by a new start, and stop stops it immediately without waiting for next tick', () => {
    const root = makeRoot();
    const t0 = new Date('2026-12-01T05:00:00Z');
    const t1 = new Date('2026-12-01T05:05:00Z');
    const t2 = new Date('2026-12-01T05:06:00Z');

    const req1 = requestLease(root, { host: 'cloud-b', ttlMin: 60, reason: 'req1', requester: 'OP' }, t0);
    const req2 = requestLease(root, { host: 'cloud-b', ttlMin: 90, reason: 'req2', requester: 'OP' }, t1);
    expect(loadLeases(root).find(l => l.id === req1.id)?.state).toBe('stopped');
    expect(loadLeases(root).find(l => l.id === req2.id)?.state).toBe('requested');
    expect(readFileSync(join(root, 'receipts.jsonl'), 'utf8')).toContain('"kind":"lease-superseded"');

    // Stopping an unactivated requested lease stops it immediately (does not sit waiting for next tick)
    const stopped = markRequesterDone(root, 'cloud-b', t2);
    expect(stopped.state).toBe('stopped');
    expect(stopped.stoppedAt).toBe(t2.toISOString());
    expect(dueLeases(root, t2)).toEqual([]);
  });

  test('expired active lease past endsAt (ghost active lease) is hidden from live view and superseded immediately by a new start', () => {
    const root = makeRoot();
    const now = new Date('2026-12-01T05:45:00Z');
    const ghostActive: Lease = {
      id: 'L-cloud-c-20261126T00',
      host: 'cloud-c',
      ttlMin: 120,
      budgetUsd: null,
      reason: 'old-active',
      requester: 'OP',
      state: 'active',
      requestedAt: '2026-11-26T00:00:00Z',
      startedAt: '2026-11-26T00:00:00Z',
      endsAt: '2026-11-26T02:00:00Z',
    };
    saveLeases(root, [ghostActive]);

    // Zero ghost leases visible on live check
    expect(isLeaseExpired(ghostActive, now)).toBe(true);
    expect(liveLease(loadLeases(root), 'cloud-c', now)).toBeUndefined();

    // New start immediately supersedes the expired active lease
    const fresh = requestLease(root, { host: 'cloud-c', ttlMin: 60, reason: 'replace-ghost', requester: 'OP' }, now);
    expect(fresh.state).toBe('requested');
    expect(loadLeases(root).find(l => l.id === ghostActive.id)?.state).toBe('stopped');
    expect(readFileSync(join(root, 'receipts.jsonl'), 'utf8')).toContain('"kind":"lease-superseded"');

    // Unexpired active lease still protects the host ("already has lease")
    const adopted = adoptLease(
      root,
      { host: 'cloud-d', startedAt: '2026-12-01T05:00:00Z', endsAt: '2026-12-01T08:00:00Z', reason: 'live-active', requester: 'OP' },
      now,
    );
    expect(adopted.state).toBe('active');
    expect(() => requestLease(root, { host: 'cloud-d', ttlMin: 60, reason: 'conflict', requester: 'OP' }, now)).toThrow(/already has lease/);
  });

  test('dueLeases auto-expires stale requested leases and writeBoard renders zero ghost leases', () => {
    const root = makeRoot();
    const oldTime = new Date('2026-11-28T00:00:00Z');
    const now = new Date('2026-12-01T05:45:00Z');
    requestLease(root, { host: 'cloud-e', ttlMin: 30, reason: 'stale-req', requester: 'OP' }, oldTime);

    const expired = expireStaleRequestedLeases(root, now);
    expect(expired).toHaveLength(1);
    expect(dueLeases(root, now)).toEqual([]);

    writeBoard(root, now);
    const board = readFileSync(join(root, 'BOARD.md'), 'utf8');
    expect(board).not.toContain('requested');
    expect(board).not.toContain('active');
  });
});
