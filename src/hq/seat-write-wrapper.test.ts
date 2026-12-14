// DR-SEAT-WRITE-WRAPPER — after the lease moves, a seat left on the former headquarters
// writes mail, a cell, and a decision through the current holder's `.hq-bin/eln` wrapper.
// The former host's own ledger stays empty. Expected hosts and counts below are literals.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hqLease, type HqDeps } from './hq.js';
import { fileLeaseStore, serializeLease, type LeaseRecord } from './lease.js';
import {
  headquartersNexus, writeSeatLedger,
  type SeatLedger, type SeatLedgerWrite, type SeatWriteApplied,
} from './seat-write-wrapper.js';

const NOW = 1_700_000_000;
const AT = '2026-12-13T00:00:00.000Z';

function lease(holder: string, generation: number): string {
  const record: LeaseRecord = { holder, generation, acquiredAt: NOW, renewedAt: NOW, ttlSeconds: 1500 };
  return serializeLease(record);
}

function hostDeps(root: string, name: string, store: ReturnType<typeof fileLeaseStore>): HqDeps {
  return {
    config: { hostName: name, arbiter: 'arbiter-test', standby: 'standby-test', ttlSeconds: 1500 },
    store, now: () => NOW, hostPath: join(root, `${name}.host`),
    localPath: join(root, `${name}.local.json`), seenPath: join(root, `${name}.seen`), log: () => {},
  };
}

/** One headquarters ledger. Rows record the host that applied them — a literal, not a read-back. */
function ledgerOf(host: string): { ledger: SeatLedger; rows: SeatWriteApplied[] } {
  const rows: SeatWriteApplied[] = [];
  return {
    rows,
    ledger: {
      host,
      apply(write, at) {
        const row = { kind: write.kind, seat: write.seat, body: write.body, at, host };
        rows.push(row);
        return row;
      },
    },
  };
}

test('a former headquarters seat write is routed to the current holder and rejected locally', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-write-wrapper-'));
  try {
    const store = fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => NOW);
    const former = hostDeps(root, 'office-hq', store);
    const current = hostDeps(root, 'cloud-hq', store);
    expect(hqLease('acquire', former).ok).toBe(true);
    expect(hqLease('release', former, { expectedHolder: 'office-hq', expectedGeneration: 1 }).ok).toBe(true);
    expect(hqLease('acquire', current).ok).toBe(true);

    const hqLedger = ledgerOf('cloud-hq');
    const staleLedger = ledgerOf('office-hq');
    const writes: readonly SeatLedgerWrite[] = [
      { kind: 'mail', seat: 'OP', body: 'lease moved — mail follows the holder' },
      { kind: 'cell', seat: 'HAND-1', body: 'DR-SEAT-WRITE-WRAPPER' },
      { kind: 'decision', seat: 'OP', body: 'keep the seat ledger on the current headquarters' },
    ];
    const routed = writes.map((write) => writeSeatLedger({
      host: 'office-hq', write, stateRoot: join(root, 'office'), hq: former, ledger: hqLedger.ledger, now: () => AT,
    }));

    expect(routed.map((row) => row.ok)).toEqual([true, true, true]);
    expect(routed.map((row) => row.rejected)).toEqual([0, 0, 0]);
    expect(routed.map((row) => row.via)).toEqual(['wrapper', 'wrapper', 'wrapper']);
    expect(routed.map((row) => row.wrapper)).toEqual([
      join(root, 'office', '.hq-bin', 'eln'),
      join(root, 'office', '.hq-bin', 'eln'),
      join(root, 'office', '.hq-bin', 'eln'),
    ]);
    expect(hqLedger.rows.map((row) => [row.kind, row.seat, row.host])).toEqual([
      ['mail', 'OP', 'cloud-hq'],
      ['cell', 'HAND-1', 'cloud-hq'],
      ['decision', 'OP', 'cloud-hq'],
    ]);
    expect(staleLedger.rows).toEqual([]);

    const valid = writeSeatLedger({
      host: 'cloud-hq', write: writes[0]!, stateRoot: join(root, 'cloud'), hq: current, ledger: hqLedger.ledger, now: () => AT,
    });
    expect(valid.ok).toBe(true);
    expect(valid.rejected).toBe(0);
    expect(valid.via).toBe('local');
    expect(valid).toMatchObject({ applied: { host: 'cloud-hq' } });

    const staleDirect = headquartersNexus({ host: 'office-hq', hq: former, ledger: staleLedger.ledger });
    expect(() => staleDirect.apply(writes[0]!, AT)).toThrow('headquarters nexus rejected mail on office-hq (holder cloud-hq)');
    expect(staleLedger.rows).toEqual([]);

    // A stale owner names its own ledger. The write is rejected and that ledger stays empty.
    const staleOwner = writeSeatLedger({
      host: 'office-hq', write: writes[1]!, stateRoot: join(root, 'office'), hq: former, ledger: staleLedger.ledger, now: () => AT,
    });
    expect(staleOwner.ok).toBe(false);
    expect(staleOwner.rejected).toBe(1);
    expect(staleOwner.via).toBe('rejected');
    expect(staleOwner).toMatchObject({ reason: "headquarters nexus on cloud-hq refused office-hq's ledger" });
    expect(staleLedger.rows).toEqual([]);
    const currentWrite = writeSeatLedger({
      host: 'cloud-hq', write: writes[1]!, stateRoot: join(root, 'cloud'), hq: current, ledger: hqLedger.ledger, now: () => AT,
    });
    expect(currentWrite.ok).toBe(true);
    expect(currentWrite.rejected).toBe(0);
    expect(currentWrite.holder).toBe('cloud-hq');
    expect(currentWrite).toMatchObject({ applied: { host: 'cloud-hq' } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a write with no current holder is rejected and no ledger row is applied', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-write-wrapper-none-'));
  try {
    const store = fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => NOW);
    const former = hostDeps(root, 'office-hq', store);
    expect(hqLease('acquire', former).ok).toBe(true);
    expect(hqLease('release', former, { expectedHolder: 'office-hq', expectedGeneration: 1 }).ok).toBe(true);
    const rows: SeatWriteApplied[] = [];
    const result = writeSeatLedger({
      host: 'office-hq', write: { kind: 'mail', seat: 'OP', body: 'nobody holds the lease' },
      stateRoot: join(root, 'office'), hq: former,
      ledger: { host: 'office-hq', apply: (write, at) => { const row = { ...write, at, host: 'office-hq' }; rows.push(row); return row; } },
      now: () => AT,
    });
    expect(result.ok).toBe(false);
    expect(result.rejected).toBe(1);
    expect(result.via).toBe('rejected');
    expect(result.holder).toBe('office-hq');
    expect(rows).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
