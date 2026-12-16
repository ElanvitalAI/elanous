// DESK-ROOM-AVOID-HONEST (12-16 15:57–16:05 KST live · 0.4.17 P0 landing delay): `eln job capacity` read «pregate room 17 ·
// need −17 → steady» while three p0 pregate-light jobs (try 2 · requeued by OP with avoid_hosts = minim5 + 9 spot hosts) waited
// «avoid-only-room» — the 17 free slots sat on hosts every queued job avoided, msb1 (the one usable host) was full. The desk's
// dispatch knew (avoid-only-room event) but its scale tick counted the avoided slots as room, so no scale-up ever reached the
// guardian. Scene: the same desk store through dispatch and the scale tick — room is only room a queued job may take now
// (jobAvoidNow · the rule dispatch reads), a requeued job is on the line, and the ask goes out past scale_up_after_min.
// No shadow mode: the live tick (liveScaleTick) with a boundary room is the path under test.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCapLedger, type RequestRow } from './capacity.js';
import { cancel, dispatchOnce, submit, type RoomHost } from './index.js';
import { capacityLedgerPath, liveDeskStore, liveScaleTick, loadJobKinds } from './live.js';

const ONE_MINUTE_MS = 60_000; // not-policy: unit conversion
const t0 = Date.UTC(2026, 11, 16, 6, 57);
const spots = Array.from({ length: 9 }, (_, k) => `spot-sim-${k}`);
const avoid = ['minim5', ...spots].join(',');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

// msb1 full (its slots taken by other work) · minim5 2 free · 9 spots 2 free each → 20 free slots, none on a non-avoided host
const roomOf = (msb1Free: number): RoomHost[] => [{ host: 'msb1', free: msb1Free }, { host: 'minim5', free: 2 }, ...spots.map((host) => ({ host, free: 2 }))];
const boundary = (msb1Free: number) => ({ room: (lane: string) => (lane === 'pregate' ? roomOf(msb1Free) : []), laneCap: () => null });

function world(o: { avoided: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'desk-room-avoid-')); dirs.push(root);
  const store = liveDeskStore(root); const kinds = loadJobKinds();
  const keys: string[] = [];
  for (let pr = 1; pr <= 3; pr++) {
    const params = { pr: String(46890 + pr), head: String(pr).repeat(40), p0: '1' };
    const first = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params }, t0 - ONE_MINUTE_MS).job;
    if (o.avoided) { // OP's resubmit: cancel the try on minim5 → the same key again with the avoid list (try 2)
      cancel(store, first.key, t0 - ONE_MINUTE_MS);
      submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { ...params, avoid_hosts: avoid, infra_retry: `sup-${pr}` } }, t0);
    }
    keys.push(first.key);
  }
  return { root, store, kinds, keys };
}
const dispatchDeps = (nowMs: number, msb1Free: number, launched: string[]) => ({
  nowMs, runnerHost: 'hq0', alive: () => true, kill: () => {},
  launch: (j: { host?: string }) => { launched.push(j.host ?? '?'); return 42; },
  room: (lane: string) => (lane === 'pregate' ? roomOf(msb1Free) : []),
  registryHosts: () => new Set(['msb1', 'minim5', ...spots]),
});
const pregateLane = (r: ReturnType<typeof liveScaleTick>) => r.lanes.find((l) => l.lane === 'pregate' && !l.jobKind);

test('avoid leaves no usable host: room and the queue are honest · the requeued jobs are on the line · a scale-up is asked', () => {
  const { root, store, kinds, keys } = world({ avoided: true });
  for (const key of keys) expect(store.read(key)).toMatchObject({ status: 'queued', attempt: 2 });
  const launched: string[] = [];
  const d = dispatchOnce(store, kinds, dispatchDeps(t0 + ONE_MINUTE_MS, 0, launched));
  expect(launched).toEqual([]);
  expect(d.queued['pregate-light']?.count).toBe(3); // the requeued try-2 jobs are visible on the line
  expect(d.avoidOnlyRoom?.map((a) => a.key).sort()).toEqual([...keys].sort());
  const first = pregateLane(liveScaleTick(root, { nowMs: t0 + ONE_MINUTE_MS }, boundary(0)));
  expect(first).toMatchObject({ queued: 3, room: 0, avoidedRoom: 20, over: true });
  expect(first?.action).toContain('avoid-only room 20');
  const later = liveScaleTick(root, { nowMs: t0 + 5 * ONE_MINUTE_MS }, boundary(0));
  expect(pregateLane(later)?.action).toMatch(/^scale-up \+\d/u);
  const asks = parseCapLedger(readFileSync(capacityLedgerPath(root), 'utf8')).filter((r): r is RequestRow => r.type === 'request' && r.lane === 'pregate');
  expect(asks).toHaveLength(1);
  expect(asks[0]!.reason).toMatchObject({ room: 0, avoidedRoom: 20 });
});

test('control: no avoid list → the same 20 slots are room · steady · no ask (unchanged behavior)', () => {
  const { root } = world({ avoided: false });
  liveScaleTick(root, { nowMs: t0 + ONE_MINUTE_MS }, boundary(0));
  const lane = pregateLane(liveScaleTick(root, { nowMs: t0 + 5 * ONE_MINUTE_MS }, boundary(0)));
  expect(lane).toMatchObject({ queued: 3, room: 20, over: false });
  expect(lane?.avoidedRoom).toBeUndefined();
  const ledger = capacityLedgerPath(root);
  expect(existsSync(ledger) && parseCapLedger(readFileSync(ledger, 'utf8')).some((r) => r.type === 'request')).toBe(false);
});

test('one usable host frees up: only its slots are room, dispatch launches there — scale and dispatch tell one story', () => {
  const { root, store, kinds } = world({ avoided: true });
  const lane = pregateLane(liveScaleTick(root, { nowMs: t0 + ONE_MINUTE_MS }, boundary(1)));
  expect(lane).toMatchObject({ room: 1, avoidedRoom: 20 });
  const launched: string[] = [];
  dispatchOnce(store, kinds, dispatchDeps(t0 + ONE_MINUTE_MS, 1, launched));
  expect(launched).toEqual(['msb1']);
});

test('past the soft window the avoid list relaxes: the avoided slots are room again in both readers', () => {
  const { root, store, kinds } = world({ avoided: true });
  const late = t0 + (kinds.desk.avoidSoftAfterMin ?? 15) * ONE_MINUTE_MS;
  const lane = pregateLane(liveScaleTick(root, { nowMs: late }, boundary(0)));
  expect(lane).toMatchObject({ room: 20 });
  expect(lane?.avoidedRoom).toBeUndefined();
  const launched: string[] = [];
  dispatchOnce(store, kinds, dispatchDeps(late, 0, launched));
  expect(launched).toHaveLength(3);
});
