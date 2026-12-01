// SCHEDULE-WAKEUP-CAP-PER-TURN (0.4.2) — done-when proof in the test universe (fake clock · temp session file · no network).
// The contract under test is the CURRENT tool contract, not the retired «6 active» one:
//   ① at most WAKEUP_MAX_ENTRIES(20) LIVE wakeups — a one-shot that already fired or is past due does not count
//   ② at most WAKEUP_MAX_CALLS_PER_TURN(12) schedule+cancel calls in one running turn — the 13th is refused, next turn resets
//   ③ hourly / every-30-min repeats are first class and wake at 00:00 and 01:00 across midnight
//   ④ a refusal over either cap is an observable event (tui.wakeup rejected{reason:cap} · loop-capped), never silent
//   ⑤ a storage failure is never recorded as success · concurrent registration and restart edges hold
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildScheduleWakeupHostTool,
  createFileWakeupPersistence,
  createWakeupScheduler,
  WAKEUP_MAX_CALLS_PER_TURN,
  WAKEUP_MAX_ENTRIES,
  type WakeupPersistence,
  type WakeupSchedulerDeps,
} from './schedule-wakeup.js';

/** 23:00 local on 2026-11-30 — one hour before the midnight wakes the field could not prove (REL 11-17). */
const T2300 = new Date(2026, 10, 30, 23, 0, 0, 0).getTime();
const ONE_MINUTE_MS = 60_000;

function fakeClock(start: number) {
  let t = start;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      if (ms <= 0) { fn(); return -1; }
      const id = ++seq;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (h: unknown) => { timers.delete(h as number); },
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        let next: [number, { at: number; fn: () => void }] | null = null;
        for (const e of timers) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
      }
      t = end;
    },
  };
}

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function rig(opts: { start?: number; turnId?: () => string | null; persist?: WakeupPersistence } = {}) {
  const clock = fakeClock(opts.start ?? T2300);
  const fires: Array<{ at: string; input: string }> = [];
  const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  let n = 0;
  const deps = (): WakeupSchedulerDeps => ({
    startTurnIfIdle: (input) => { fires.push({ at: hhmm(clock.now()), input }); return { opened: true, turnId: `auto-${++n}` }; },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    log: (c, event, data) => { expect(c).toBe('tui.wakeup'); logs.push({ event, data }); },
    ...(opts.turnId ? { currentTurnId: opts.turnId } : {}),
    ...(opts.persist ? { persist: opts.persist } : {}),
  });
  return { clock, fires, logs, deps, s: createWakeupScheduler(deps()) };
}

describe('① live cap 20 — fired / past-due one-shots are excluded', () => {
  test('20 upcoming fill the cap; once 5 one-shots fire, 5 new are accepted again', () => {
    expect(WAKEUP_MAX_ENTRIES).toBe(20);
    const r = rig();
    for (let i = 0; i < 20; i++) expect(r.s.schedule({ delaySeconds: 120 + i * 60, reason: `live${i}` }).ok).toBe(true);
    expect(r.s.schedule({ delaySeconds: 3600, reason: 'live20' }).ok).toBe(false);
    r.clock.advance(6.5 * ONE_MINUTE_MS); // live0..live4 fire (02..06 min) · live5 (07 min) not yet
    expect(r.fires).toHaveLength(5);
    expect(r.s.list()).toHaveLength(15);
    for (let i = 0; i < 5; i++) expect(r.s.schedule({ delaySeconds: 3600 + i * 60, reason: `refill${i}` }).ok).toBe(true);
    expect(r.s.list()).toHaveLength(20);
    expect(r.s.schedule({ delaySeconds: 7200, reason: 'refill5' }).ok).toBe(false);
    r.s.dispose();
  });
});

describe('② 12 schedule+cancel calls per running turn — the 13th is refused, the next turn resets', () => {
  test('schedule and cancel share one budget; loop-capped is logged once per refused call; next turn id gets a fresh 12', () => {
    expect(WAKEUP_MAX_CALLS_PER_TURN).toBe(12);
    let turn = 'turn-A';
    const r = rig({ turnId: () => turn });
    for (let i = 0; i < 8; i++) expect(r.s.schedule({ delaySeconds: 120 + i, reason: `a${i}` }).ok).toBe(true);
    for (let i = 1; i <= 4; i++) expect(r.s.tryCancel(`w${i}`).ok).toBe(true); // 12 calls
    const s13 = r.s.schedule({ delaySeconds: 600, reason: 'a13' });
    expect(s13.ok).toBe(false);
    expect(s13.ok ? '' : s13.error).toContain('다음 턴에');
    const c14 = r.s.tryCancel('w5');
    expect(c14).toMatchObject({ ok: false, capped: true });
    expect(r.logs.filter(l => l.event === 'loop-capped').map(l => [l.data.turnId, l.data.count, l.data.action]))
      .toEqual([['turn-A', 13, 'schedule'], ['turn-A', 14, 'cancel']]);
    expect(r.s.list()).toHaveLength(4); // a refused call changed nothing
    turn = 'turn-B';
    for (let i = 0; i < 12; i++) expect(r.s.schedule({ delaySeconds: 1200 + i, reason: `b${i}` }).ok).toBe(true);
    expect(r.s.schedule({ delaySeconds: 1800, reason: 'b12' }).ok).toBe(false);
    r.s.dispose();
  });
});

describe('③ repeats are first class — hourly and every 30 minutes wake at 00:00 and 01:00', () => {
  test('from 23:00: repeat 60 → 00:00·01:00 · repeat 30 → 23:30·00:00·00:30·01:00 · at "00:00" / "01:00" one-shots → tomorrow', () => {
    const r = rig();
    const hourly = r.s.schedule({ repeatMinutes: 60, reason: '매시 점검' });
    const half = r.s.schedule({ repeatMinutes: 30, reason: '매 30분 점검' });
    const midnight = r.s.schedule({ at: '00:00', reason: '자정 깨움' });
    const one = r.s.schedule({ at: '01:00', reason: '01시 깨움' });
    for (const res of [hourly, half, midnight, one]) expect(res.ok).toBe(true);
    expect(midnight.ok && new Date(midnight.entry.dueAt).getDate()).toBe(1); // 12-01, i.e. tomorrow
    r.clock.advance(2 * 60 * ONE_MINUTE_MS + ONE_MINUTE_MS); // → 01:01
    const at = (reason: string) => r.fires.filter(f => f.input.includes(reason)).map(f => f.at);
    expect(at('매시 점검')).toEqual(['00:00', '01:00']);
    expect(at('매 30분 점검')).toEqual(['23:30', '00:00', '00:30', '01:00']);
    expect(at('자정 깨움')).toEqual(['00:00']);
    expect(at('01시 깨움')).toEqual(['01:00']);
    // one-shots are gone after firing; repeats stay armed
    expect(r.s.list().map(e => e.reason).sort()).toEqual(['매 30분 점검', '매시 점검']);
    r.s.dispose();
  });
});

describe('④ refusing over the cap is an event', () => {
  test('the 21st live wakeup → rejected{reason:cap} log · code cap · oldest ids to cancel', () => {
    const r = rig();
    for (let i = 0; i < 20; i++) r.s.schedule({ delaySeconds: 120 + i, reason: `e${i}` });
    const over = r.s.schedule({ delaySeconds: 900, reason: 'e20' });
    expect(over).toMatchObject({ ok: false, code: 'cap' });
    expect(over.ok ? [] : (over as { oldest?: Array<{ id: string }> }).oldest?.map(e => e.id)).toEqual(['w1', 'w2', 'w3', 'w4', 'w5']);
    const capLogs = r.logs.filter(l => l.event === 'rejected' && l.data.reason === 'cap');
    expect(capLogs).toHaveLength(1);
    expect(String(capLogs[0]!.data.error)).toContain('상한 20');
    r.s.dispose();
  });
});

describe('⑤ edges — storage failure, concurrent registration, restart', () => {
  test('a failed save is never recorded as success: ok:false, nothing listed, no scheduled log, no fire, file untouched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wake-cap-'));
    try {
      const file = join(dir, 'w.json');
      const real = createFileWakeupPersistence(file);
      real.save([]);
      const before = readFileSync(file, 'utf8');
      const r = rig({ persist: { load: () => real.load(), save: () => { throw new Error('disk full'); } } });
      const res = r.s.schedule({ repeatMinutes: 60, reason: '저장 실패' });
      expect(res.ok).toBe(false);
      expect(r.s.list()).toEqual([]);
      expect(r.logs.map(l => l.event)).not.toContain('scheduled');
      expect(r.logs.map(l => l.event)).toContain('persist-save-failed');
      r.clock.advance(3 * 60 * ONE_MINUTE_MS);
      expect(r.fires).toEqual([]);
      expect(readFileSync(file, 'utf8')).toBe(before);
      r.s.dispose();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('concurrent tool calls at the boundary: 19 held + 3 in flight → exactly one more accepted; same reason twice → one entry', async () => {
    const r = rig();
    for (let i = 0; i < 19; i++) r.s.schedule({ delaySeconds: 120 + i, reason: `held${i}` });
    const tool = buildScheduleWakeupHostTool(r.s);
    const ctx = {} as never;
    const out = await Promise.all(['x', 'y', 'z'].map(k => tool.handler({ delaySeconds: 900, reason: `race-${k}` }, ctx))) as Array<Record<string, unknown>>;
    expect(out.filter(o => 'scheduled' in o)).toHaveLength(1);
    expect(out.filter(o => 'error' in o || o.success === false)).toHaveLength(2);
    expect(r.s.list()).toHaveLength(20);
    const r2 = rig();
    const tool2 = buildScheduleWakeupHostTool(r2.s);
    await Promise.all([1, 2].map(() => tool2.handler({ repeatMinutes: 30, reason: '같은 점검' }, ctx)));
    expect(r2.s.list()).toHaveLength(1);
    r.s.dispose();
    r2.s.dispose();
  });

  test('restart at 23:40 keeps the hourly and the 00:00 wake: the new process fires 00:00 and 01:00, once each', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wake-cap-'));
    try {
      const file = join(dir, 'w.json');
      const r = rig({ persist: createFileWakeupPersistence(file) });
      expect(r.s.schedule({ repeatMinutes: 60, reason: '매시 점검' }).ok).toBe(true);
      expect(r.s.schedule({ at: '00:00', reason: '자정 깨움' }).ok).toBe(true);
      r.clock.advance(40 * ONE_MINUTE_MS);
      r.s.dispose();
      const s2 = createWakeupScheduler(r.deps());
      expect(s2.list().map(e => e.reason).sort()).toEqual(['매시 점검', '자정 깨움']);
      r.clock.advance(81 * ONE_MINUTE_MS); // → 01:01
      expect(r.fires.map(f => `${f.at} ${f.input.includes('매시') ? 'hourly' : 'midnight'}`).sort())
        .toEqual(['00:00 hourly', '00:00 midnight', '01:00 hourly']);
      s2.dispose();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
