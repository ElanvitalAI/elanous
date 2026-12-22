import { expect, test } from 'bun:test';
import { hostRoom } from '../../../kit/stage-slots/remote-lane.js';
import { replayPregateCeiling } from './pregate-ceiling-from-demand.js';

test('14 spots and queue 120 reach host room; empty queue shrinks; service rate changes the ceiling', () => {
  const r = replayPregateCeiling();
  expect(r.room).toBe(42);
  expect(r.burst).toEqual({ cap: 42, ceiling: 42, required: 60 }); // Source: R-TST36 contract 14 spots; 7×2+7×4 room; 120×5/10 demand.
  expect(r.empty).toEqual({ cap: 6, ceiling: 6, required: 0 }); // Source: R-TST36 stage-slots.yaml test.floor, empty queue.
  expect(r.fast.ceiling).toBe(6);
  expect(r.slow.ceiling).toBe(20);
});

test('resource facts only lower slots_per_host, including zero room and missing measurements', () => {
  const h = { host: 'fixture', ok: true, why: 'ready', capacity: null, active: 0 };
  const p = { slotsPerHost: 4, ramGbPerSlot: 16, coresPerSlot: 4 };
  expect(hostRoom({ ...h, ramGb: 32, ncpu: 16 }, p)).toBe(2);
  expect(hostRoom({ ...h, ramGb: 64, ncpu: 16 }, p)).toBe(4);
  expect(hostRoom({ ...h, ramGb: 128, ncpu: 64 }, p)).toBe(4);
  expect(hostRoom({ ...h, ramGb: 64, ncpu: 4 }, p)).toBe(1);
  expect(hostRoom({ ...h, ramGb: 8, ncpu: 16 }, p)).toBe(0);
  expect(hostRoom(h, p)).toBe(4);
  expect(hostRoom({ ...h, ramGb: NaN, ncpu: NaN }, p)).toBe(4);
  expect(hostRoom({ ...h, capacity: 4, active: 3 }, p)).toBe(1); // Source: R-TST36 synthetic four leases, three active.
  expect(hostRoom({ ...h, ok: false }, p)).toBe(0);
  expect(hostRoom({ ...h, ramGb: 128, ncpu: 64 }, { ...p, slotsPerHost: 2 })).toBe(2);
});
