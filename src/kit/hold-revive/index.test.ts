// DR-RAIL-FREEZE-TTL — expired freeze HOLDs revive exactly the triggers they paused · state-based (a failed revive retries next sweep)
// · a trigger retired later on purpose stays retired · a trigger another active freeze HOLD names is left alone · strict unlock list.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addHold, expireDue, liftHold, readHolds, reviveTriggersOf } from '../../hold-ledger/hold-ledger.js';
import { reviveExpiredHoldTriggers, type TriggerRow } from './index.js';

const T0 = new Date('2026-12-14T07:20:00+09:00'); // 출처: seat-state/OP/dr-1213/failover/RUN-0800.md (07:20 drill start)
const H = 3_600_000;
const at = (ms: number) => new Date(T0.getTime() + ms);
function world(rows: Record<string, TriggerRow>, failOnce: Set<string> = new Set()) {
  const revived: string[] = [];
  return { revived, reviver: { row: (id: string) => rows[id] ?? null, revive: (id: string) => {
    if (failOnce.delete(id)) throw new Error(`registry busy (${id})`);
    revived.push(id); rows[id] = { stage: 'live', updatedAt: new Date().toISOString() };
  } } };
}

test('unlock revive-triggers:<ids> parses only as a whole first token', () => {
  expect(reviveTriggersOf('revive-triggers:cron-rail-regular-2h-48de,rail,rail-on-condition · rail-release of DRF-1')).toEqual(['cron-rail-regular-2h-48de', 'rail', 'rail-on-condition']);
  expect(reviveTriggersOf('revive-triggers:a,b/extra · x')).toEqual([]);
  expect(reviveTriggersOf('rail-release of DRF-1')).toEqual([]);
});

test('the drill died before rail-release: the 4 h HOLD expires → the paused triggers come back · a failed revive retries next sweep', () => {
  const root = mkdtempSync(join(tmpdir(), 'hold-revive-'));
  try {
    addHold(root, { owner: 'GUARDIAN', cells: ['DR-RAIL-FREEZE-TTL'], reason: 'DR drill: regular rail paused', unlock: 'revive-triggers:a,b,c · rail-release of DRF-1', ttlMs: 4 * H, by: 'OP' }, { now: T0 });
    const rows: Record<string, TriggerRow> = { a: { stage: 'retired', updatedAt: at(60_000).toISOString() }, b: { stage: 'live', updatedAt: at(0).toISOString() }, c: { stage: 'retired', updatedAt: at(60_000).toISOString() } };
    const w = world(rows, new Set(['c']));
    expect(reviveExpiredHoldTriggers(readHolds(root, at(H)), w.reviver, at(H).getTime())).toEqual([]);   // inside the 4 h: nothing
    expireDue(root, { by: 'JUD' }, { now: at(4 * H + 60_000) });
    const first = reviveExpiredHoldTriggers(readHolds(root, at(4 * H + 60_000)), w.reviver, at(4 * H + 60_000).getTime());
    expect(first.map((r) => `${r.trigger}:${r.result}`)).toEqual(['a:revived', 'b:not-retired', 'c:error']);
    const second = reviveExpiredHoldTriggers(readHolds(root, at(4 * H + 120_000)), w.reviver, at(4 * H + 120_000).getTime());   // next sweep
    expect(second.map((r) => `${r.trigger}:${r.result}`)).toEqual(['a:not-retired', 'b:not-retired', 'c:revived']);
    expect(w.revived).toEqual(['a', 'c']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guards: retired again later on purpose stays retired · named by another active freeze HOLD stays · lifted HOLD never revives', () => {
  const root = mkdtempSync(join(tmpdir(), 'hold-revive-'));
  try {
    addHold(root, { owner: 'GUARDIAN', cells: ['DR-RAIL-FREEZE-TTL'], reason: 'drill 1', unlock: 'revive-triggers:a,b', ttlMs: 4 * H, by: 'OP' }, { now: T0 });
    addHold(root, { owner: 'GUARDIAN', cells: ['DR-RAIL-FREEZE-TTL'], reason: 'drill 2', unlock: 'revive-triggers:b', ttlMs: 8 * H, by: 'OP' }, { now: at(H) });
    const lifted = addHold(root, { owner: 'GUARDIAN', cells: ['DR-RAIL-FREEZE-TTL'], reason: 'drill 3', unlock: 'revive-triggers:z', ttlMs: 4 * H, by: 'OP' }, { now: T0 });
    liftHold(root, lifted.id, { by: 'OP', reason: 'drill ended: rail revived' }, { now: at(H) });
    expireDue(root, { by: 'JUD' }, { now: at(4 * H + 60_000) });
    const rows: Record<string, TriggerRow> = { a: { stage: 'retired', updatedAt: at(5 * H).toISOString() }, b: { stage: 'retired', updatedAt: at(60_000).toISOString() }, z: { stage: 'retired', updatedAt: at(60_000).toISOString() } };
    const w = world(rows);
    const out = reviveExpiredHoldTriggers(readHolds(root, at(6 * H)), w.reviver, at(6 * H).getTime());
    expect(out.map((r) => `${r.trigger}:${r.result}`)).toEqual(['a:retired-later', 'b:held-by-active']);
    expect(w.revived).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
