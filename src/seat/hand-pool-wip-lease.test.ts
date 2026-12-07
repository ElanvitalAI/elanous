// SEAT-POOL-IDLE-IGNORES-WIP — a hand holding an active work (WIP) lease is never idle in the hand pool or the
// steward matching table; release restores idle and assignment eligibility when no other blocker exists.
// Independent literals; the lease ledger is a real file in a temp dir read through the real reader.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeWipSeats, acquireLease, cellWriterLeasePath, fileLeaseStore, releaseLease } from '../nexus/cell-writer-lease.js';
import { buildHandPool, pickPoolHand } from './hand-pool.js';
import { buildMatchingTable } from '../resource-opt/matching-table.js';

const NOW = Date.parse('2026-12-06T12:00:00.000Z');
const SILENCE_MIN = 45; // Source: work-pull.yaml writer.lease_min
const seats = new Set(['HAND-A', 'HAND-B']);
const ladder = { hq: 'HQ', parentOf: () => 'SPACE', depthOf: () => 3 };
const panes = [{ seat: 'HAND-A', state: 'IDLE', since: NOW - 60_000 }, { seat: 'HAND-B', state: 'IDLE', since: NOW }];

describe('hand pool WIP lease', () => {
  test('an active work lease keeps the holder working and unpickable; release restores idle and assignment', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-pool-wip-lease-'));
    try {
      const store = fileLeaseStore(cellWriterLeasePath(root));
      acquireLease(store, { version: '0.4.8', cell: 'HELD', seat: 'HAND-A', worktree: root, head: 'fake', nowMs: NOW }, SILENCE_MIN);
      expect(activeWipSeats(store.read(), NOW, SILENCE_MIN)).toEqual(new Set(['HAND-A']));
      const pool = (wipLeaseSeats: ReadonlySet<string>) => buildHandPool({ now: NOW, seats, ladder, cells: [], history: [],
        panes: new Map(panes.map((p) => [p.seat, p as { state: string; since: number }])), wipLeaseSeats });
      const live = pool(activeWipSeats(store.read(), NOW, SILENCE_MIN));
      expect(live.find((e) => e.seat === 'HAND-A')?.state).toBe('working');
      expect(pickPoolHand(live, 'SPACE')?.seat).toBe('HAND-B');
      releaseLease(store, { version: '0.4.8', cell: 'HELD', seat: 'HAND-A', nowMs: NOW });
      expect(activeWipSeats(store.read(), NOW, SILENCE_MIN).size).toBe(0);
      const released = pool(activeWipSeats(store.read(), NOW, SILENCE_MIN));
      expect(released.find((e) => e.seat === 'HAND-A')?.state).toBe('idle');
      expect(pickPoolHand(released, 'SPACE')?.seat).toBe('HAND-A');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('the steward matching table never counts or offers a lease holder; release restores both', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-pool-wip-lease-'));
    try {
      const store = fileLeaseStore(cellWriterLeasePath(root));
      acquireLease(store, { version: '0.4.8', cell: 'HELD', seat: 'HAND-A', worktree: root, head: 'fake', nowMs: NOW }, SILENCE_MIN);
      const table = (wipLeaseSeats: ReadonlySet<string>) => buildMatchingTable({ now: NOW, version: '0.4.8', hqSeat: 'HQ', panes,
        cells: [{ id: 'NEXT', title: 'Next', status: 'yellow', updatedAt: '2026-12-06T12:00:00.000Z' }], wipLeaseSeats,
        writerWindowMs: 3_600_000, prs: [], greenLanes: [], judgeQueue: [] });
      const live = table(activeWipSeats(store.read(), NOW, SILENCE_MIN));
      expect(live.summary.idle).toBe(1);
      expect(live.rows.filter((r) => r.kind === 'assign').map((r) => r.seat)).toEqual(['HAND-B']);
      releaseLease(store, { version: '0.4.8', cell: 'HELD', seat: 'HAND-A', nowMs: NOW });
      const released = table(activeWipSeats(store.read(), NOW, SILENCE_MIN));
      expect(released.summary.idle).toBe(2);
      expect(released.rows.filter((r) => r.kind === 'assign').map((r) => r.seat)).toEqual(['HAND-A']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
