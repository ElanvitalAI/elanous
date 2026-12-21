import { expect, test } from 'bun:test';
import { classifyIdleLive, type IdleLiveInput } from './idle-live.js';
import type { CellWriterLease } from '../nexus/cell-writer-lease.js';

const now = Date.parse('2026-01-01T12:00:00Z');
const lease = (seat: string, cell: string, startedAt = '2026-01-01T11:59:00Z'): CellWriterLease => ({ seat, cell, version: 'v', worktree: '/tmp/w', head: 'abc', startedAt, endedAt: null, lastReceiptAt: null, lastReceipt: null });
const base = (): IdleLiveInput => ({ nowMs: now, leaseSilenceMin: 10, isHand: s => s.startsWith('HAND-'), hasWork: () => true, panes: [], cells: [], leases: [] });

test('only live idle unowned hands are idle-with-work; holders are separate', () => {
  const input: IdleLiveInput = { ...base(), panes: [
    { seat: 'HAND-A', state: 'IDLE', sinceMs: 1 }, { seat: 'HAND-B', state: 'IDLE', sinceMs: 2 },
    { seat: 'HAND-C', state: 'IDLE', sinceMs: 3 }, { seat: 'HAND-D', state: 'IDLE', sinceMs: 4 },
    { seat: 'HAND-E', state: 'EXITED', sinceMs: 5 }, { seat: 'HAND-F', state: 'WORKING', sinceMs: 6 },
    { seat: 'OP', state: 'IDLE', sinceMs: 7 },
  ], cells: [{ owner: 'HAND-B', status: 'yellow' }, { writer: 'HAND-C', status: 'red' }], leases: [lease('HAND-D', 'X'), lease('HAND-Z', 'Z')] };
  expect(classifyIdleLive(input)).toEqual({ idleWithWork: [{ seat: 'HAND-A', sinceMs: 1 }], stalledHolders: [{ seat: 'HAND-B', sinceMs: 2 }, { seat: 'HAND-C', sinceMs: 3 }, { seat: 'HAND-D', sinceMs: 4 }] });
});

test('hands without a live pane are excluded even when work is ready', () => {
  const input: IdleLiveInput = { ...base(), panes: [
    { seat: 'HAND-LIVE', state: 'IDLE', sinceMs: 1 },
    { seat: 'HAND-EXITED', state: 'EXITED', sinceMs: 2 },
  ], leases: [lease('HAND-NO-PANE', 'X')] };
  expect(classifyIdleLive(input)).toEqual({ idleWithWork: [{ seat: 'HAND-LIVE', sinceMs: 1 }], stalledHolders: [] });
});

test('expired or released lease is not active, and busy pane wins duplicate', () => {
  const released = { ...lease('HAND-B', 'B'), endedAt: '2026-01-01T11:59:30Z' };
  const input: IdleLiveInput = { ...base(), panes: ['A','B','C'].map(s => ({ seat: `HAND-${s}`, state: 'IDLE', sinceMs: 1 })).concat([{ seat: 'HAND-C', state: 'WORKING', sinceMs: 2 }]), leases: [lease('HAND-A', 'A', '2026-01-01T11:00:00Z'), lease('HAND-B', 'B'), released] };
  expect(classifyIdleLive(input)?.idleWithWork.map(x => x.seat)).toEqual(['HAND-A', 'HAND-B']);
});

test('unavailable ready-work observation does not produce a partial or zero count', () => {
  const panes = [{ seat: 'HAND-A', state: 'IDLE', sinceMs: 1 }, { seat: 'HAND-B', state: 'IDLE', sinceMs: 2 }];
  expect(classifyIdleLive({ ...base(), panes, hasWork: s => s === 'HAND-A' ? true : null })).toBeNull();
  expect(classifyIdleLive({ ...base(), panes, hasWork: () => { throw new Error('board unreadable'); } })).toBeNull();
});

test('missing observation is unmeasured; aliases are canonical; work availability matters', () => {
  expect(classifyIdleLive({ ...base(), cells: null })).toBeNull();
  expect(classifyIdleLive({ ...base(), panes: null })).toBeNull();
  expect(classifyIdleLive({ ...base(), leases: null })).toBeNull();
  const input: IdleLiveInput = { ...base(), panes: [{ seat: 'OLD', state: 'IDLE', sinceMs: 1 }, { seat: 'HAND-B', state: 'IDLE', sinceMs: 1 }], canon: s => s === 'OLD' ? 'HAND-A' : s, hasWork: s => s !== 'HAND-B' };
  expect(classifyIdleLive(input)?.idleWithWork.map(x => x.seat)).toEqual(['HAND-A']);
});

test('idle classification scans the lease history once across distinct cells', () => {
  let scans = 0;
  const rows = [lease('HAND-A', 'a'), lease('HAND-B', 'b')];
  const iterate = rows[Symbol.iterator].bind(rows);
  rows[Symbol.iterator] = () => { scans++; return iterate(); };
  const result = classifyIdleLive({ ...base(), leases: rows,
    panes: [{ seat: 'HAND-B', state: 'IDLE', sinceMs: 1 }] });
  expect(result?.stalledHolders).toEqual([{ seat: 'HAND-B', sinceMs: 1 }]);
  expect(scans).toBe(1);
});
