// GATE-DESK-TICK-SUBTHREAD-TIMEOUT — the ledger memos never pay Object.isFrozen on a hit (JSC walks the whole array: ~0.2 s on the
// ~650k-row HQ ledger, once per lane host per desk pass) · a grown shared snapshot folds only its new rows.
import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLedgerSnapshot, latestSlotCapacityPolicy, readResourceLedgerShared, slotCapacityPolicyIndex } from './resource-ledger.js';
import { activeHostSlots } from '../kit/stage-slots/live.js';

const line = (host: string, capacity: number) =>
  `${JSON.stringify({ event: 'slot-capacity-policy', at: '2026-12-18T05:00:00.000Z', writer: 'RES', policy: { kind: 'host', host, capacity } })}\n`;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const ledgerFile = (body: string): string => { const d = mkdtempSync(join(tmpdir(), 'ledger-memo-')); dirs.push(d); const p = join(d, 'events.jsonl'); writeFileSync(p, body); return p; };

/** Count Object.isFrozen calls whose argument is `target` while `fn` runs. */
function frozenChecksOn(target: object, fn: () => void): number {
  const real = Object.isFrozen; let n = 0;
  Object.isFrozen = ((o: unknown) => { if (o === target) n++; return real(o); }) as typeof Object.isFrozen;
  try { fn(); } finally { Object.isFrozen = real; }
  return n;
}

test('a shared snapshot is known without Object.isFrozen · a memo hit never asks it again', () => {
  const path = ledgerFile(line('a', 1) + line('b', 2));
  const snap = readResourceLedgerShared(path);
  expect(frozenChecksOn(snap, () => expect(isLedgerSnapshot(snap)).toBe(true))).toBe(0);
  expect(latestSlotCapacityPolicy(snap, 'host', 'a')?.capacity).toBe(1);
  const checks = frozenChecksOn(snap, () => { for (let i = 0; i < 50; i++) for (const h of ['a', 'b', 'c']) latestSlotCapacityPolicy(snap, 'host', h); });
  expect(checks).toBe(0);
  const records = () => [{ kind: 'host', state: 'active', host: 'a' }];
  const first = activeHostSlots(snap, records);
  expect(frozenChecksOn(snap, () => { for (let i = 0; i < 50; i++) expect(activeHostSlots(snap, records)).toBe(first); })).toBe(0);
  expect(first.get('a')).toBe(1);
});

test('a grown snapshot folds its new rows on top of the old index: same answers as a full fold · the old snapshot is untouched', () => {
  const path = ledgerFile(line('a', 1) + line('b', 2) + line('a', 3));
  const before = readResourceLedgerShared(path);
  const old = slotCapacityPolicyIndex(before);
  appendFileSync(path, line('b', 7) + line('c', 4));
  const grown = readResourceLedgerShared(path);
  expect(grown).not.toBe(before);
  expect(grown.length).toBe(before.length + 2);
  expect(isLedgerSnapshot(grown)).toBe(true);
  const idx = slotCapacityPolicyIndex(grown);
  expect(idx).not.toBe(old);
  expect(latestSlotCapacityPolicy(grown, 'host', 'a')?.capacity).toBe(3); // an old row stays the latest when no new row re-caps it
  expect(latestSlotCapacityPolicy(grown, 'host', 'b')?.capacity).toBe(7);
  expect(latestSlotCapacityPolicy(grown, 'host', 'c')?.capacity).toBe(4);
  expect(latestSlotCapacityPolicy(before, 'host', 'b')?.capacity).toBe(2); // the old snapshot's index did not change
  expect(latestSlotCapacityPolicy(before, 'host', 'c')).toBeUndefined();
  const full = slotCapacityPolicyIndex([...grown]); // a mutable copy folds from the head
  expect([...idx.get('host')!].sort()).toEqual([...full.get('host')!].sort());
});

test('a mutable array is still folded per lookup (r2 unchanged)', () => {
  const path = ledgerFile(line('a', 1));
  const events = [...readResourceLedgerShared(path)];
  expect(isLedgerSnapshot(events)).toBe(false);
  expect(slotCapacityPolicyIndex(events)).not.toBe(slotCapacityPolicyIndex(events));
});

test('LEDGER-SNAPSHOT-CHAIN-LEAK: a long-lived reader keeps only the newest snapshot of a growing ledger', async () => {
  const path = ledgerFile(line('a', 1));
  const old: WeakRef<object>[] = [];
  const readOnce = (i: number) => { appendFileSync(path, line('a', i + 2)); const snap = readResourceLedgerShared(path); slotCapacityPolicyIndex(snap); old.push(new WeakRef(snap)); };
  for (let i = 0; i < 40; i++) { readOnce(i); await Bun.sleep(0); }
  Bun.gc(true); await Bun.sleep(0); Bun.gc(true);
  // the newest is held on purpose; the conservative collector may still see a few stack slots
  expect(old.filter(ref => ref.deref()).length).toBeLessThan(old.length / 4);
  expect(latestSlotCapacityPolicy(readResourceLedgerShared(path), 'host', 'a')?.capacity).toBe(41);
});
