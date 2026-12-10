// GATE-DESK-UNDERFILL-1209 (12-09 22:1x KST · `eln job capacity`: pregate 줄 39 · room 9 · 실행 2): the desk's running pregate count
// sawtoothed 12 → 2 → 12 with the queue > 30. A host's room was ⌊ncpu × headroom − load1⌋ — the desk's own runs already in load1 —
// and dispatchLaneRoom took those runs off it a second time, so a busy host closed long before its gate-remote slot pool was full
// (live msb1: load 16.6 with 6 runs → measured 7, pool 8 → old free 1 · right 2; at load 22 old free 0 while the pool had 2).
// Fix: liveRoom carries the pool (`slotCap`) beside the measured room; the runs come off the pool only.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dispatchLaneRoom, parseJobKinds, type Job } from './index.js';

const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
const run = (host: string, n: number): Job[] => Array.from({ length: n }, (_, i) => ({ key: `pregate-light-${host}-${i}`, kind: 'pregate-light', host, status: 'running' }) as unknown as Job);

test('measured room is not charged twice: the desk runs come off the slot pool only (live 12-09 msb1 · minim5)', () => {
  // msb1: 32 cores × 0.75 − load 16.6 → measured 7 · pool 8 · 6 desk runs there → free 2 (was 7 − 6 = 1)
  // minim5: 18 × 0.75 − 5.95 → measured 7 · pool 8 · 2 runs → free 6 (was 5)
  const hosts = [{ host: 'msb1', free: 7, slotCap: 8 }, { host: 'minim5', free: 7, slotCap: 8 }];
  const r = dispatchLaneRoom('pregate', hosts, [...run('msb1', 6), ...run('minim5', 2)], kinds);
  expect(r.free.get('msb1')).toBe(2);
  expect(r.free.get('minim5')).toBe(6);
  expect(r.total).toBe(8);
});

test('a loaded host still closes on load: measured room bounds the pool (no overcommit past free cores)', () => {
  const r = dispatchLaneRoom('pregate', [{ host: 'msb1', free: 1, slotCap: 8 }], run('msb1', 2), kinds);
  expect(r.free.get('msb1')).toBe(1);
});

test('a full pool closes the host whatever the load says (the flock slots on the host are physical)', () => {
  const r = dispatchLaneRoom('pregate', [{ host: 'msb1', free: 7, slotCap: 8 }], run('msb1', 8), kinds);
  expect(r.free.get('msb1')).toBe(0);
});

test('a room row without a pool (guardian lease · slot count) keeps the old subtraction', () => {
  const r = dispatchLaneRoom('pregate', [{ host: 'leased', free: 4 }], run('leased', 3), kinds);
  expect(r.free.get('leased')).toBe(1);
});

test('the lane cap still binds over the hosts (cap-bound stays a cap signal)', () => {
  const r = dispatchLaneRoom('pregate', [{ host: 'msb1', free: 7, slotCap: 8 }, { host: 'minim5', free: 7, slotCap: 8 }], run('msb1', 2), kinds, 5);
  expect(r.budget).toBe(3);
  expect(r.total).toBe(3);
});
