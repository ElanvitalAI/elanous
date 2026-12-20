import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildScheduleWakeupHostTool, createFileWakeupPersistence, createWakeupScheduler } from './schedule-wakeup.js';
import { openTriggerRegistry } from '../../loops/trigger-registry.js';
import { listSessionTriggers, sessionTriggerGraphId } from '../../loops/session-triggers.js';

// 출처: #48175 — fixture cap of 20 leaves room for the longest test's seven calls; the cap test overrides it.
function rig(limit = 20) {
  const path = join(mkdtempSync(join(tmpdir(), 'wake-cancel-all-')), 'wakes.json');
  const disk = createFileWakeupPersistence(path);
  let fail = false, turn = 'one', next = 0;
  const timers = new Map<number, () => void>();
  const scheduler = createWakeupScheduler({
    now: () => 1_000_000, currentTurnId: () => turn, maxCallsPerTurn: limit,
    setTimer: fn => { const id = ++next; timers.set(id, fn); return id; },
    clearTimer: id => { timers.delete(id as number); },
    startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }),
    persist: { load: () => disk.load(), save: entries => { if (fail) throw new Error('disk failure'); disk.save(entries); } },
  });
  const tool = buildScheduleWakeupHostTool(scheduler);
  const call = (args: Record<string, unknown>) => tool.handler(args, {} as never) as Promise<Record<string, any>>;
  return { path, timers, scheduler, call, fail: (v: boolean) => { fail = v; }, turn: (v: string) => { turn = v; } };
}

test('host cancel-all removes all current-session timers and persists once; single cancel remains independent', async () => {
  const r = rig();
  const other = rig();
  await r.call({ reason: 'one', delaySeconds: 120 });
  await r.call({ reason: 'two', delaySeconds: 180, repeatMinutes: 5 });
  await other.call({ reason: 'other session', delaySeconds: 120 });
  const ids = r.scheduler.list().map(e => e.id);
  expect((await r.call({ action: 'cancel-all' })).cancelled).toEqual(ids);
  expect(r.timers.size).toBe(0);
  expect(JSON.parse(readFileSync(r.path, 'utf8'))).toEqual([]);
  expect(other.scheduler.list()).toHaveLength(1);
  expect((await r.call({ action: 'cancel-all' })).cancelled).toEqual([]);
  const one = await r.call({ reason: 'single', delaySeconds: 120 });
  expect((await r.call({ action: 'cancel', id: one.scheduled.id })).cancelled).toBe(one.scheduled.id);
  expect((await r.call({ action: 'cancel', id: one.scheduled.id })).error).toContain('no pending');
  r.scheduler.dispose(); other.scheduler.dispose();
});

test('failed save preserves entries, original live timers and disk; retry succeeds', async () => {
  const r = rig();
  await r.call({ reason: 'one', delaySeconds: 120 });
  await r.call({ reason: 'two', delaySeconds: 180 });
  const before = readFileSync(r.path, 'utf8');
  const timers = [...r.timers.keys()];
  r.fail(true);
  expect((await r.call({ action: 'cancel-all' })).error).toContain('disk failure');
  expect(r.scheduler.list()).toHaveLength(2);
  expect([...r.timers.keys()]).toEqual(timers);
  expect(readFileSync(r.path, 'utf8')).toBe(before);
  r.fail(false);
  expect((await r.call({ action: 'cancel-all' })).cancelled).toHaveLength(2);
  expect(r.timers.size).toBe(0);
  r.scheduler.dispose();
});

test('bulk cancel costs exactly one call and cannot bypass turn cap', async () => {
  const r = rig(2);
  await r.call({ reason: 'one', delaySeconds: 120 });
  await r.call({ reason: 'two', delaySeconds: 180 });
  expect((await r.call({ action: 'cancel-all' })).error).toContain('상한');
  expect(r.scheduler.list()).toHaveLength(2);
  r.turn('two');
  expect((await r.call({ action: 'cancel-all' })).cancelled).toHaveLength(2);
  expect((await r.call({ reason: 'next', delaySeconds: 120 })).scheduled).toBeDefined();
  expect((await r.call({ action: 'cancel-all' })).error).toContain('상한');
  r.scheduler.dispose();
});

for (const failRollback of [false, true]) test(`registry second retirement failure rolls back batch (file rollback fails: ${failRollback})`, () => {
  const dir = mkdtempSync(join(tmpdir(), 'wake-registry-'));
  const path = join(dir, 'wakes.json');
  const disk = createFileWakeupPersistence(path);
  const db = openTriggerRegistry(join(dir, 'state'));
  const timers = new Map<number, () => void>();
  let next = 0, failRestore = false;
  const scheduler = createWakeupScheduler({
    now: () => 1_000_000,
    setTimer: fn => { const id = ++next; timers.set(id, fn); return id; },
    clearTimer: id => { timers.delete(id as number); },
    startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }),
    registryDb: db, sessionId: 'session-a',
    persist: { load: () => disk.load(), save: entries => {
      if (failRestore && entries.length) throw new Error('injected restore failure');
      disk.save(entries);
    } },
  });
  expect(scheduler.schedule({ reason: 'one', delaySeconds: 120 }).ok).toBe(true);
  expect(scheduler.schedule({ reason: 'two', delaySeconds: 180 }).ok).toBe(true);
  const before = scheduler.list();
  const fileBefore = readFileSync(path, 'utf8');
  const timerBefore = [...timers.entries()];
  const rowsBefore = listSessionTriggers(db, { sessionId: 'session-a', includeRetired: true });
  expect(rowsBefore).toHaveLength(2);
  const target = sessionTriggerGraphId('wakeup', 'session-a', before[1]!.id).replaceAll("'", "''");
  db.exec(`CREATE TRIGGER inject_failure BEFORE UPDATE ON session_trigger_payloads WHEN NEW.graph_id = '${target}' AND NEW.retired_reason = 'wakeup-cancelled' BEGIN SELECT RAISE(ABORT, 'injected registry failure'); END`);
  failRestore = failRollback;
  const result = scheduler.cancelAll();
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected failure');
  expect(result.error).toContain('injected registry failure');
  expect(result.cancelled).toBeUndefined();
  expect(scheduler.list()).toEqual(before);
  expect([...timers.entries()]).toEqual(timerBefore);
  expect(listSessionTriggers(db, { sessionId: 'session-a', includeRetired: true })).toEqual(rowsBefore);
  if (failRollback) {
    expect(result.error).toContain('file rollback');
    expect(result.error).toContain('injected restore failure');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([]);
  } else {
    expect(readFileSync(path, 'utf8')).toBe(fileBefore);
    db.exec('DROP TRIGGER inject_failure');
    const retry = scheduler.cancelAll();
    expect(retry).toEqual({ ok: true, cancelled: before.map(e => e.id) });
    expect(timers.size).toBe(0);
    expect(listSessionTriggers(db, { sessionId: 'session-a', includeRetired: true }).every(row => row.stage === 'retired')).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([]);
  }
  scheduler.dispose();
  db.close();
});
