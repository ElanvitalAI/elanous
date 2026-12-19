import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAutoCompactBreakerTripped, resetAutoCompactBreaker } from '../compact/auto-state.js';
import { exerciseStall } from '../ux-sim/sim-world/supervisors/LOOP-STALL-COMPACTION-NOOP.js';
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

for (const failure of ['null', 'throw'] as const) {
  test(`stall compacts persisted history after oversize summary returns ${failure}`, async () => {
    const state = mkdtempSync(join(tmpdir(), 'stall-'));
    try {
      await exerciseStall(state, failure);
    } finally {
      resetAutoCompactBreaker();
      rmSync(state, { recursive: true, force: true });
    }
  });
}

test('an open auto breaker allows one cooldown-gated stall probe and recovers on success', async () => {
  const state = mkdtempSync(join(tmpdir(), 'stall-probe-'));
  try {
    const failed = await exerciseStall(state, 'unavailable');
    expect(failed.attempts.length).toBeGreaterThan(0);
    expect(isAutoCompactBreakerTripped()).toBeTrue();
    const retry = await exerciseStall(join(state, 'retry'), 'unavailable');
    expect(retry.attempts).toHaveLength(1);
    const result = await exerciseStall(join(state, 'recovery'), 'probe');
    expect(result.attempts).toHaveLength(1);
    expect(isAutoCompactBreakerTripped()).toBeFalse();
  } finally {
    resetAutoCompactBreaker();
    rmSync(state, { recursive: true, force: true });
  }
});
