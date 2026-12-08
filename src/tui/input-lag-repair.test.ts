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
  expect(repair.claim('session')).toBe(3400);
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
