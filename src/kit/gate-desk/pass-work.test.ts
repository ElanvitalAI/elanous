import { expect, test } from 'bun:test';
import { deskPassWorkBudget, passRoom, passWorkBudget } from './pass-work.js';
import type { Job } from './index.js';

const job = (kind: string, lane = 'pregate', slots = 1): Job => ({ key: `${kind}-${Math.random()}`, kind, status: 'queued', by: 'test', queuedAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), attempt: 1, params: {}, host: undefined, result: undefined } as Job & { kind: string; lane?: string; slots?: number });

test('room normalization keeps a full server at 0, drops an unread one and floors fractional room', () => {
  expect(passRoom([{ host: 'a', free: 2.9 }, { host: 'b', free: 0 }, { host: 'c', free: Number.NaN }])).toEqual([{ host: 'a', free: 2 }, { host: 'b', free: 0 }]);
});

test('pass room is a one-pass lane ledger: accepted jobs debit once and overflow does not', () => {
  const a = job('a'), b = job('b'), c = job('c');
  const ledger = passWorkBudget({ room: { pregate: 2 }, laneOf: () => 'pregate' });
  expect(ledger.canReserve(a)).toBe(true);
  expect(ledger.reserve(a)).toBe(true);
  expect(ledger.reserve(b)).toBe(true);
  expect(ledger.canReserve(c)).toBe(false);
  expect(ledger.reserve(c)).toBe(false);
  expect(ledger.remaining.get('pregate')).toBe(0);
});

test('a job larger than the remaining room cannot consume it, and requester work is not lane-bounded', () => {
  const ledger = passWorkBudget({ room: { pregate: 3 }, laneOf: j => j.kind === 'requester' ? null : 'pregate', slotsOf: j => j.kind === 'wide' ? 2 : 1 });
  expect(ledger.reserve(job('wide'))).toBe(true);
  expect(ledger.reserve(job('wide'))).toBe(false);
  expect(ledger.remaining.get('pregate')).toBe(1);
  expect(ledger.reserve(job('requester'))).toBe(true);
  expect(ledger.remaining.get('pregate')).toBe(1);
});

test('desk adapter uses declared kind lane and slot size', () => {
  const kinds = new Map([
    ['one', { id: 'one', lane: 'pregate', room: 'lane', slots: 1 }],
    ['wide', { id: 'wide', lane: 'pregate', room: 'lane', slots: 2 }],
    ['local', { id: 'local', lane: 'hq', room: 'requester', slots: 8 }],
  ]) as never;
  const ledger = deskPassWorkBudget({ pregate: 2 }, kinds);
  expect(ledger.reserve(job('wide'))).toBe(true);
  expect(ledger.reserve(job('one'))).toBe(false);
  expect(ledger.reserve(job('local'))).toBe(true);
});
