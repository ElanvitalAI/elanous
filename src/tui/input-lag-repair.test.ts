import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAutoCompactBreakerTripped, resetAutoCompactBreaker } from '../compact/auto-state.js';
import { exerciseStall } from '../ux-sim/sim-world/supervisors/LOOP-STALL-COMPACTION-NOOP.js';
import { expect, test } from 'bun:test';
import { createInputLagRepair, repairInputLag } from './input-lag-repair.js';
import { openMsgStore } from '../msg/msg-store.js';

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

test('failed repairs reach RUN-DOCTOR once a day per session, and once more when the session keeps being restarted', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'stall-mail-')), mailPath = join(stateRoot, 'alerts.db');
  const restarts = (n: number, hoursAgo: number) => Array.from({ length: n }, () => JSON.stringify({
    at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), sessionId: 'no-such-session', restart: 'exec-resume' })).join('\n') + '\n';
  const file = join(stateRoot, 'tui-loop-stall', 'loop-stall.jsonl');
  const fail = () => repairInputLag({ stateRoot, sessionId: 'no-such-session', stallMs: 6200 }, { mailPath });
  try {
    mkdirSync(join(stateRoot, 'tui-loop-stall'));
    writeFileSync(file, restarts(10, 1) + restarts(30, 25));
    await fail(); await fail();
    const store = openMsgStore(mailPath);
    try {
      expect(store.list('RUN-DOCTOR').map(m => m.body.includes('was restarted'))).toEqual([false]);
      writeFileSync(file, restarts(11, 1));
      await fail(); await fail();
      const mails = store.list('RUN-DOCTOR');
      expect(mails.map(m => m.body.includes('restarted 11 times in 24 h (limit 10)'))).toEqual([false, true]);
      expect(mails.every(m => m.intent === 'request')).toBeTrue();
    } finally { store.close(); }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
