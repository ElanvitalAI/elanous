import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  acquireLease,
  activeLease,
  CELL_WRITER_LEASE_ABSORBED,
  fileLeaseStore,
  leaseAnswer,
  recordLeaseReceipt,
  releaseLease,
  summarizeWriterCheckKpi,
  sweepSilent,
  workerOwnershipKey,
  writerLeaseSilenceMin,
} from './cell-writer-lease.js';

const minuteMs = 60 * 1000; // Source: #41991 — one SI minute, clock step only
const at = Date.parse('2026-12-02T05:00:00.000Z');
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function world() {
  const root = mkdtempSync(join(tmpdir(), 'cell-writer-lease-'));
  dirs.push(root);
  return fileLeaseStore(join(root, 'nexus', 'cell-writer-leases.jsonl'));
}

describe('CELL-WRITER-LEASE-LEDGER', () => {
  test('10 writer-unknown hands each get the ledger answer', () => {
    const store = world();
    const hands = Array.from({ length: 10 }, (_, i) => `HAND-${i + 1}`);
    for (const seat of hands) {
      const got = acquireLease(store, { version: '0.4.3', cell: `CELL-${seat}`, seat, worktree: `/wt/${seat}`, head: `h${seat}`, nowMs: at });
      expect(got.ok).toBe(true);
    }
    const answers = hands.map((seat) => leaseAnswer(activeLease(store.read(), '0.4.3', `CELL-${seat}`, at + 1_000), seat));
    expect(answers.filter((line) => line?.includes('you hold') && line.includes('worktree') && line.includes('head'))).toHaveLength(10);
  });

  test('a second seat on the same cell is refused', () => {
    const store = world();
    const first = acquireLease(store, { version: '0.4.3', cell: 'CELL-A', seat: 'HAND-1', worktree: '/wt/h1', head: 'aaa', nowMs: at });
    const second = acquireLease(store, { version: '0.4.3', cell: 'CELL-A', seat: 'HAND-2', worktree: '/wt/h2', head: 'bbb', nowMs: at + minuteMs });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.holder.seat).toBe('HAND-1');
    expect(activeLease(store.read(), '0.4.3', 'CELL-A', at + minuteMs)?.seat).toBe('HAND-1');
  });

  test('45 minutes with no receipt returns the cell', () => {
    const store = world();
    acquireLease(store, { version: '0.4.3', cell: 'CELL-A', seat: 'HAND-1', worktree: '/wt/h1', head: 'aaa', nowMs: at });
    const silentFor = writerLeaseSilenceMin() * minuteMs + 1;
    expect(activeLease(store.read(), '0.4.3', 'CELL-A', at + silentFor)).toBeUndefined();
    const returned = sweepSilent(store, at + silentFor);
    expect(returned).toHaveLength(1);
    expect(returned[0]?.endedAt).toBeTruthy();
    const next = acquireLease(store, { version: '0.4.3', cell: 'CELL-A', seat: 'HAND-2', worktree: '/wt/h2', head: 'ccc', nowMs: at + silentFor });
    expect(next.ok).toBe(true);
  });

  test('a receipt inside the window keeps the same writer', () => {
    const store = world();
    acquireLease(store, { version: '0.4.3', cell: 'CELL-A', seat: 'HAND-1', worktree: '/wt/h1', head: 'aaa', nowMs: at, receipt: 'pregate:1' });
    const later = at + (writerLeaseSilenceMin() - 1) * minuteMs;
    const again = acquireLease(store, { version: '0.4.3', cell: 'CELL-A', seat: 'hand-1', worktree: '/wt/h1', head: 'bbb', nowMs: later, receipt: 'pregate:2' });
    expect(again.ok && again.renewed).toBe(true);
    expect(activeLease(store.read(), '0.4.3', 'CELL-A', later + 40 * minuteMs)?.head).toBe('bbb');
    expect(releaseLease(store, { version: '0.4.3', cell: 'CELL-A', seat: 'HAND-2', nowMs: later })?.endedAt).toBeUndefined();
    expect(releaseLease(store, { version: '0.4.3', cell: 'CELL-A', seat: 'HAND-1', nowMs: later })?.endedAt).toBeTruthy();
  });

  test('workerOwnershipKey, absorbed table, recordLeaseReceipt, and audit KPI zero unknown writers', () => {
    const store = world();
    expect(workerOwnershipKey(' hand-1 ')).toBe('HAND-1');
    expect(CELL_WRITER_LEASE_ABSORBED.map((e) => e.id)).toEqual([
      'WRITER-CHECK-INTENT-GATE-E4',
      'WORK-PULL-OPEN-PR-WRITER',
      'CELL-OWNER-RELEASE-VERB',
    ]);
    acquireLease(store, { version: '0.4.3', cell: 'CELL-R', seat: 'SIM-R', worktree: '/wt/r', head: 'h1', nowMs: at });
    const rec = recordLeaseReceipt(store, { version: '0.4.3', cell: 'CELL-R', seat: 'sim-r', receipt: 'pregate:999', nowMs: at + 10_000 });
    expect(rec?.lastReceipt).toBe('pregate:999');
    expect(rec?.lastReceiptAt).toBe(new Date(at + 10_000).toISOString());
    expect(recordLeaseReceipt(store, { version: '0.4.3', cell: 'CELL-R', seat: 'OTHER', receipt: 'bad', nowMs: at + 20_000 })).toBeUndefined();
    expect(summarizeWriterCheckKpi([
      { resolvedByLease: true, cause: 'writer-unknown' },
      { resolvedByLease: false, cause: 'writer-unknown' },
    ])).toEqual({ totalHands: 2, leaseAnswered: 1, unknownWriterHands: 1 });
  });
});
