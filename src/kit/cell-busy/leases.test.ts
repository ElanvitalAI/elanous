import { describe, expect, test } from 'bun:test';
import { cellBusyWhy, leaseKey, liveLeasesByCell } from './index.js';

describe('CELL-CLAIM-BLOCKS-FLEET-PICK · live leases', () => {
  const p = { claimExpireMin: 180, openPrStaleMin: null, exemptCells: /^LAND-REPAIR-/, ignoreClaimant: null, evidencePr: true };
  const NOW = Date.parse('2026-12-15T03:00:00Z');
  const V = '0.4.16';
  const row = (cell: string, seat: string, minAgo: number, endedAt: string | null = null, version = V) =>
    ({ version, cell, seat, startedAt: new Date(NOW - minAgo * 60_000).toISOString(), endedAt, lastReceiptAt: null });
  test('C2: a live lease of another seat makes the board\'s cell busy · the caller\'s own lease does not', () => {
    const leases = liveLeasesByCell([row('A', 'HAND-12', 5)], NOW, 45);
    expect(cellBusyWhy({ id: 'A', version: V }, { nowMs: NOW, leases }, p)).toBe(`leased by HAND-12 since ${new Date(NOW - 5 * 60_000).toISOString()}`);
    expect(cellBusyWhy({ id: 'A', version: V }, { nowMs: NOW, leases }, p, 'HAND-12')).toBeNull();
    expect(cellBusyWhy({ id: 'LAND-REPAIR-1', version: V }, { nowMs: NOW, leases: liveLeasesByCell([row('LAND-REPAIR-1', 'HAND-12', 5)], NOW, 45) }, p)).toBeNull();
  });
  test('#46614 r1 core 2: the same cell id on two boards keeps two leases · a board reads only its own · no board = no lease check', () => {
    const leases = liveLeasesByCell([row('X', 'HAND-1', 5, null, '0.4.16'), row('X', 'HAND-2', 2, null, '0.4.17')], NOW, 45);
    expect([leases.get(leaseKey('0.4.16', 'X'))?.seat, leases.get(leaseKey('0.4.17', 'X'))?.seat]).toEqual(['HAND-1', 'HAND-2']);
    expect(cellBusyWhy({ id: 'X', version: '0.4.16' }, { nowMs: NOW, leases }, p)).toStartWith('leased by HAND-1 ');
    expect(cellBusyWhy({ id: 'X', version: '0.4.17' }, { nowMs: NOW, leases }, p)).toStartWith('leased by HAND-2 ');
    expect(cellBusyWhy({ id: 'X', version: '0.4.18' }, { nowMs: NOW, leases }, p)).toBeNull();
    expect(cellBusyWhy({ id: 'X' }, { nowMs: NOW, leases }, p)).toBeNull();
  });
  test('E1: an expired · ended · gone lease no longer holds its cell · the latest row per board·cell wins', () => {
    const leases = liveLeasesByCell([row('OLD', 'HAND-9', 60), row('END', 'HAND-9', 5, new Date(NOW).toISOString()), row('GONE', 'FLEET-BATCH@h#1', 5),
      row('AGAIN', 'HAND-3', 10), { ...row('AGAIN', 'HAND-3', 2), endedAt: new Date(NOW).toISOString() }], NOW, 45, (s) => s.startsWith('FLEET-BATCH@'));
    expect([...leases.keys()]).toEqual([]);
  });
});
