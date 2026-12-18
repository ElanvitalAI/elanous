import { expect, test } from 'bun:test';
import { createInputLagRepair } from './input-lag-repair.js';

test('nearest-rank p90 triggers only above 1000 ms and consumes the window once', () => {
  const repair = createInputLagRepair(() => 0);
  for (let i = 0; i < 17; i++) repair.note('session', 12);
  repair.note('session', 1000);
  repair.note('session', 3400);
  expect(repair.claim('session')).toBeNull();
  repair.note('session', 3400);
  expect(repair.claim('session')).toBeNull();
  repair.note('session', 3400);
  expect(repair.claim('session')).toEqual({ p90: 3400 });
  for (let i = 0; i < 20; i++) repair.note('session', 3400);
  expect(repair.claim('session')).toBeNull();
});

test('a stale window or samples from another session cannot trigger compaction', () => {
  let now = 0;
  const repair = createInputLagRepair(() => now);
  for (let i = 0; i < 20; i++) repair.note('first', 3400);
  expect(repair.claim('second')).toBeNull();
  now = 60_001;
  expect(repair.claim('first')).toBeNull();
  repair.note('second', 3400);
  expect(repair.claim('second')).toBeNull();
});

test('a stall expires and cannot transfer to a different session', () => {
  let now = 0;
  const repair = createInputLagRepair(() => now);
  repair.noteStall('first', 6200);
  expect(repair.claim('second')).toBeNull();
  now = 60_001;
  expect(repair.claim('first')).toBeNull();
  repair.noteStall('first', 6200);
  repair.note('second', 12);
  expect(repair.claim('second')).toBeNull();
  expect(repair.claim('first')).toBeNull();
});

test('a failed clock read does not consume the pending stall', () => {
  let fail = false;
  const repair = createInputLagRepair(() => {
    if (fail) throw new Error('clock unavailable');
    return 0;
  });
  repair.noteStall('session', 6200);
  fail = true;
  expect(repair.claim('session')).toBeNull();
  fail = false;
  expect(repair.claim('session')).toEqual({ stallMs: 6200 });
  repair.noteStall('session', 6500);
  expect(repair.claim('session')).toBeNull();
});
