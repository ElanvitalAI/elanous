// TEST-RUN-DESK-TICK-TIMEOUT — latestSlotCapacityPolicy reads a per-array index (one ledger walk), same answers as before.
import { expect, test } from 'bun:test';
import { latestSlotCapacityPolicy, slotCapacityPolicyIndex, type ResourceLedgerEvent } from './resource-ledger.js';
import { countedLedger, naiveCap, syntheticLedger } from '../ux-sim/sim-world/ops/desk-tick-ledger-index.js';

const row = (host: string, capacity: number, writer = 'RES', kind = 'host') =>
  ({ event: 'slot-capacity-policy', at: '2026-12-15T05:00:00.000Z', writer, policy: { kind, host, capacity } }) as unknown as ResourceLedgerEvent;

test('latest RES row wins · non-RES and other kinds never answer · an uncapped host is undefined', () => {
  const events = [row('a', 1), row('b', 2), row('a', 5), row('a', 9, 'OP'), row('b', 7, 'RES', 'gate-slot')];
  expect(latestSlotCapacityPolicy(events, 'host', 'a')?.capacity).toBe(5);
  expect(latestSlotCapacityPolicy(events, 'host', 'b')?.capacity).toBe(2);
  expect(latestSlotCapacityPolicy(events, 'gate-slot', 'b')?.capacity).toBe(7);
  expect(latestSlotCapacityPolicy(events, 'host', 'c')).toBeUndefined();
  expect(latestSlotCapacityPolicy(events, 'pod-pool', 'a')).toBeUndefined();
});

test('every host of every lane costs one ledger walk · a new array gets its own index', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const hosts = Array.from({ length: 24 }, (_, i) => `h${i}`);
  const rows = syntheticLedger(hosts, 5_000, random);
  const ledger = countedLedger(rows);
  for (let lane = 0; lane < 3; lane++) for (const h of hosts) expect(latestSlotCapacityPolicy(ledger.events, 'host', h)?.capacity ?? null).toBe(naiveCap(rows, 'host', h));
  expect(ledger.walks()).toBe(1);
  expect(slotCapacityPolicyIndex(ledger.events)).toBe(slotCapacityPolicyIndex(ledger.events));
  const grown = [...rows, row('h23', 4)];
  expect(latestSlotCapacityPolicy(grown, 'host', 'h23')?.capacity).toBe(4);
  expect(latestSlotCapacityPolicy(ledger.events, 'host', 'h23')).toBeUndefined();
});

test('r1: a row pushed onto the same array returns the new cap (the memo is not keyed by identity alone)', () => {
  const events: ResourceLedgerEvent[] = [row('a', 1), row('b', 2)];
  expect(latestSlotCapacityPolicy(events, 'host', 'a')?.capacity).toBe(1);
  expect(latestSlotCapacityPolicy(events, 'host', 'c')).toBeUndefined();
  events.push(row('a', 6), row('c', 3));
  expect(latestSlotCapacityPolicy(events, 'host', 'a')?.capacity).toBe(6);
  expect(latestSlotCapacityPolicy(events, 'host', 'c')?.capacity).toBe(3);
  events.push(row('a', 8, 'OP')); // a non-RES row grows the array but never sets a cap
  expect(latestSlotCapacityPolicy(events, 'host', 'a')?.capacity).toBe(6);
});

test('r2: same array · same length · the latest RES row replaced in place → the new cap (only frozen snapshots are memoized)', () => {
  const events: ResourceLedgerEvent[] = [row('a', 1), row('a', 5), row('b', 2)];
  expect(latestSlotCapacityPolicy(events, 'host', 'a')?.capacity).toBe(5);
  events[1] = row('a', 9); // the middle row (the latest for a) replaced — length and last row unchanged
  expect(latestSlotCapacityPolicy(events, 'host', 'a')?.capacity).toBe(9);
  events[1] = row('c', 4); // replaced by another host's row → a falls back to its earlier row
  expect(latestSlotCapacityPolicy(events, 'host', 'a')?.capacity).toBe(1);
  expect(latestSlotCapacityPolicy(events, 'host', 'c')?.capacity).toBe(4);
  expect(slotCapacityPolicyIndex(events)).not.toBe(slotCapacityPolicyIndex(events)); // a mutable array is folded per lookup
  const snapshot = Object.freeze([...events]);
  expect(slotCapacityPolicyIndex(snapshot)).toBe(slotCapacityPolicyIndex(snapshot)); // the shared reader's frozen snapshot is memoized
});
