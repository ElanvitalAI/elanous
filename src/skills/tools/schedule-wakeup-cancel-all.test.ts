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

// WAKE-CANCEL-ALL-CRASH-SAFE: a refused registry leaves the file untouched; a refused file brings the registry rows back.
for (const refuse of ['registry', 'file', 'file and registry restore'] as const) test(`cancel-all keeps every wake when ${refuse} refuses`, () => {
  const dir = mkdtempSync(join(tmpdir(), 'wake-registry-'));
  const path = join(dir, 'wakes.json');
  const disk = createFileWakeupPersistence(path);
  const db = openTriggerRegistry(join(dir, 'state'));
  const timers = new Map<number, () => void>();
  let next = 0, failSave = false;
  const saves: number[] = [];
  const deps = {
    now: () => 1_000_000,
    setTimer: (fn: () => void) => { const id = ++next; timers.set(id, fn); return id; },
    clearTimer: (id: unknown) => { timers.delete(id as number); },
    startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }) as const,
    registryDb: db, sessionId: 'session-a',
  };
  const scheduler = createWakeupScheduler({ ...deps, persist: { load: () => disk.load(), save: entries => {
    if (failSave) throw new Error('injected save failure');
    saves.push(entries.length);
    disk.save(entries);
  } } });
  expect(scheduler.schedule({ reason: 'one', delaySeconds: 120 }).ok).toBe(true);
  expect(scheduler.schedule({ reason: 'two', delaySeconds: 180 }).ok).toBe(true);
  const before = scheduler.list();
  const fileBefore = readFileSync(path, 'utf8');
  const timerBefore = [...timers.entries()];
  const savesBefore = saves.length;
  const live = () => listSessionTriggers(db, { sessionId: 'session-a' }).map(row => [row.triggerId, row.dueAtMs]);
  const liveBefore = live();
  expect(liveBefore).toHaveLength(2);
  const target = sessionTriggerGraphId('wakeup', 'session-a', before[1]!.id).replaceAll("'", "''");
  if (refuse === 'registry') db.exec(`CREATE TRIGGER inject_failure BEFORE UPDATE ON session_trigger_payloads WHEN NEW.graph_id = '${target}' AND NEW.retired_reason = 'wakeup-cancelled' BEGIN SELECT RAISE(ABORT, 'injected registry failure'); END`);
  else failSave = true;
  if (refuse === 'file and registry restore') db.exec(`CREATE TRIGGER inject_failure BEFORE UPDATE ON session_trigger_payloads WHEN NEW.graph_id = '${target}' AND NEW.retired_reason IS NULL AND OLD.retired_reason IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected registry failure'); END`);
  const result = scheduler.cancelAll();
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected failure');
  expect(result.error).toContain(refuse === 'registry' ? 'injected registry failure' : 'injected save failure');
  expect(result.cancelled).toBeUndefined();
  expect(scheduler.list()).toEqual(before);
  expect([...timers.entries()]).toEqual(timerBefore);
  expect(readFileSync(path, 'utf8')).toBe(fileBefore);
  expect(saves).toHaveLength(savesBefore);
  failSave = false;
  if (refuse === 'file and registry restore') {
    expect(result.error).toContain(`registry restore ${before[1]!.id}`);
    db.exec('DROP TRIGGER inject_failure');
    const restarted = createWakeupScheduler({ ...deps, persist: createFileWakeupPersistence(path) });
    expect(restarted.list().map(e => e.id)).toEqual(before.map(e => e.id));
    expect(live()).toEqual(liveBefore);
    restarted.dispose();
  } else {
    expect(live()).toEqual(liveBefore);
    db.exec('DROP TRIGGER IF EXISTS inject_failure');
    expect(scheduler.cancelAll()).toEqual({ ok: true, cancelled: before.map(e => e.id) });
    expect(timers.size).toBe(0);
    expect(live()).toEqual([]);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([]);
  }
  scheduler.dispose();
  db.close();
});

// Production passes no setTimer: the registry row is what fires a wake. When that row cannot come back, the wake must still fire.
test('a wake whose registry row cannot be restored still fires in this session, without a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wake-registry-live-'));
  const disk = createFileWakeupPersistence(join(dir, 'wakes.json'));
  const db = openTriggerRegistry(join(dir, 'state'));
  let now = 1_000_000, failSave = false;
  const fired: string[] = [];
  const scheduler = createWakeupScheduler({
    now: () => now, registryDb: db, sessionId: 'session-a',
    startTurnIfIdle: text => { fired.push(text); return { opened: true, turnId: 'auto-1' } as never; },
    persist: { load: () => disk.load(), save: entries => { if (failSave) throw new Error('injected save failure'); disk.save(entries); } },
  });
  expect(scheduler.schedule({ reason: 'only wake', delaySeconds: 120 }).ok).toBe(true);
  db.exec(`CREATE TRIGGER inject_failure BEFORE UPDATE ON session_trigger_payloads WHEN NEW.retired_reason IS NULL AND OLD.retired_reason IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected registry failure'); END`);
  failSave = true;
  now += 120_000; // the wake is due by the time the cancel is refused
  const result = scheduler.cancelAll();
  expect(result.ok ? '' : result.error).toContain('registry restore');
  failSave = false;
  for (let i = 0; i < 100 && fired.length === 0; i++) await Bun.sleep(5);
  expect(fired).toHaveLength(1);
  expect(fired[0]).toContain('only wake');
  await Bun.sleep(20);
  expect(fired).toHaveLength(1);
  scheduler.dispose(); db.close();
});

// A repeating wake asks for its next row each time it fires. While the registry keeps refusing, this session keeps firing it; when the
// registry answers again, the row is back and nothing fires twice.
test('a repeating wake keeps firing while the registry refuses its row, and hands back once it answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wake-registry-repeat-'));
  const disk = createFileWakeupPersistence(join(dir, 'wakes.json'));
  const db = openTriggerRegistry(join(dir, 'state'));
  let now = 1_000_000, failSave = false;
  const fired: string[] = [];
  const scheduler = createWakeupScheduler({
    now: () => now, registryDb: db, sessionId: 'session-a',
    startTurnIfIdle: text => { fired.push(text); now += 600_000; return { opened: true, turnId: `auto-${fired.length}` } as never; },
    persist: { load: () => disk.load(), save: entries => { if (failSave) throw new Error('injected save failure'); disk.save(entries); } },
  });
  expect(scheduler.schedule({ reason: 'patrol', delaySeconds: 600, repeatMinutes: 10 }).ok).toBe(true);
  db.exec(`CREATE TRIGGER inject_failure BEFORE UPDATE ON session_trigger_payloads WHEN NEW.retired_reason IS NULL AND OLD.retired_reason IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected registry failure'); END`);
  failSave = true;
  now += 600_000;
  expect(scheduler.cancelAll().ok).toBe(false);
  failSave = false;
  const until = async (n: number): Promise<void> => { for (let i = 0; i < 200 && fired.length < n; i++) { await Bun.sleep(5); } };
  await until(3);
  expect(fired.length).toBeGreaterThanOrEqual(3);
  expect(fired.every(text => text.includes('patrol'))).toBe(true);
  db.exec('DROP TRIGGER inject_failure');
  const before = fired.length;
  await until(before + 1);
  await Bun.sleep(50);
  expect(fired).toHaveLength(before + 1); // the row is registered again: the registry fires the next one, not a second timer
  expect(listSessionTriggers(db, { sessionId: 'session-a' }).filter(r => !(r as { retiredReason?: string }).retiredReason)).toHaveLength(1);
  scheduler.dispose(); db.close();
});
