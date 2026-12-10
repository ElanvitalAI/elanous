// TSC-SLOT-FAILFAST (내부 문서 `SMART-RECEIPT` §4.9 ①) — the 12-07 scenes on fake ports with the real policy file.
// Expectations are independent literals: 30 GB spot · 14 GB .d.ts emit → acquired with no wait; a kind that can never fit → refused
// at once; an optional caller waits optional_wait_sec, not wait_sec; 64 GB and larger hosts keep the full 16 GB reserve.
import { expect, test } from 'bun:test';
import { acquireSlot, admitSlot, effectiveReserveGb, type SlotEntry, type SlotPorts } from './slot-ledger.js';
import { loadTscRadiusPolicy } from './live.js';

const slots = loadTscRadiusPolicy().slots;

function fakePorts(state: { entries: SlotEntry[]; locked: boolean; now: number; mem: { totalGb: number; availableGb: number } }, logs: string[], sleeps: number[]): SlotPorts {
  return {
    now: () => state.now, alive: () => true, memory: () => state.mem,
    lock: () => (state.locked ? false : (state.locked = true)), unlock: () => { state.locked = false; },
    read: () => [...state.entries], write: (e) => { state.entries = [...e]; },
    sleep: (ms) => { sleeps.push(ms); state.now += ms; }, log: (l) => logs.push(l),
  };
}

test('policy: reserve fraction 0.25 and optional wait 30 s (one YAML)', () => {
  expect(slots.memReserveFrac).toBe(0.25);
  expect(slots.optionalWaitSec).toBe(30);
  expect(slots.waitSec).toBe(600);
});

test('reserve = min(mem_reserve_gb, total × frac): 30 GB spot → 7.5 · 64 GB → 16 · 128 GB → 16 · 512 GB → 16', () => {
  expect(effectiveReserveGb({ totalGb: 30, availableGb: 29 }, slots)).toBe(7.5);
  expect(effectiveReserveGb({ totalGb: 64, availableGb: 60 }, slots)).toBe(16);
  expect(effectiveReserveGb({ totalGb: 128, availableGb: 100 }, slots)).toBe(16);
  expect(effectiveReserveGb({ totalGb: 512, availableGb: 400 }, slots)).toBe(16);
});

test('scene 12-07 spot: 30 GB host · .d.ts emit land-full tsgo 14 GB → acquired at once (was 600 s wait then refused)', () => {
  const logs: string[] = []; const sleeps: number[] = [];
  const state = { entries: [] as SlotEntry[], locked: false, now: 0, mem: { totalGb: 30, availableGb: 29 } };
  const r = acquireSlot('land-full', { pid: 7, owner: 'dts-emit:23cf5b4a62bb', gb: 14 }, fakePorts(state, logs, sleeps), slots);
  expect(r.ok).toBe(true);
  expect(r.waitedMs).toBe(0);
  expect(sleeps).toEqual([]);
  expect(logs).toEqual(['TSC_SLOT acquired kind=land-full owner=dts-emit:23cf5b4a62bb land-full 14 GB · 14/22 GB waited=0s']);
});

test('edge: a kind that can never fit this host is refused at once — no queue wait', () => {
  const logs: string[] = []; const sleeps: number[] = [];
  const state = { entries: [] as SlotEntry[], locked: false, now: 0, mem: { totalGb: 30, availableGb: 30 } };
  const r = acquireSlot('gate-full', { pid: 7, owner: 'pregate:abc', gb: 27 }, fakePorts(state, logs, sleeps), slots);
  expect(r).toEqual({ ok: false, why: 'never-fits: gate-full 27 GB > 22 GB (MemTotal 30 − reserve 7.5)', waitedMs: 0 });
  expect(sleeps).toEqual([]);
  expect(logs).toEqual(['TSC_SLOT refused kind=gate-full owner=pregate:abc reason=never-fits why="never-fits: gate-full 27 GB > 22 GB (MemTotal 30 − reserve 7.5)" waited=0s']);
});

test('edge: a full ledger on a host where the kind can fit still queues (required wait unchanged)', () => {
  const logs: string[] = []; const sleeps: number[] = [];
  const entry = (pid: number, gb: number): SlotEntry => ({ id: `e${pid}`, pid, kind: 'gate-full', gb, startedAt: 0, owner: `o${pid}` });
  const state = { entries: [entry(1, 16), entry(2, 16), entry(3, 8)], locked: false, now: 0, mem: { totalGb: 64, availableGb: 30 } };
  const r = acquireSlot('gate-full', { pid: 9, owner: 'pregate:def', gb: 27 }, fakePorts(state, logs, sleeps), slots);
  expect(r).toEqual({ ok: false, why: 'no-free-slot: ledger full: 3 running ≈ 40 GB + gate-full 27 GB > 48 GB', waitedMs: 600_000 });
});

test('edge: an optional caller waits optional_wait_sec (30 s), not wait_sec (600 s)', () => {
  const logs: string[] = []; const sleeps: number[] = [];
  const entry = (pid: number, gb: number): SlotEntry => ({ id: `e${pid}`, pid, kind: 'gate-full', gb, startedAt: 0, owner: `o${pid}` });
  const state = { entries: [entry(1, 16), entry(2, 16), entry(3, 8)], locked: false, now: 0, mem: { totalGb: 64, availableGb: 30 } };
  const r = acquireSlot('land-full', { pid: 9, owner: 'dts-emit:abc', gb: 14 }, fakePorts(state, logs, sleeps), slots, slots.optionalWaitSec);
  expect(r).toEqual({ ok: false, why: 'no-free-slot: ledger full: 3 running ≈ 40 GB + land-full 14 GB > 48 GB', waitedMs: 30_000 });
});

test('large host unchanged: 64 GB · available 20 → affected 6 GB refused for memory as before (reserve 16)', () => {
  expect(admitSlot('affected', [], { totalGb: 64, availableGb: 20 }, slots, 6)).toEqual({
    ok: false, why: 'mem available 20 GB − 16 reserve < affected 6 GB', capGb: 48, usedGb: 0,
  });
});
