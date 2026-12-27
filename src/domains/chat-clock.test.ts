import { automationMayUse } from '../acp/automation-tools.js';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { ChatClock, changeChatClockJob, chatClockJobs, chatClockPolicy, claimDue, dueOf, runLine, setChatClockJob, TOO_MANY_ON, type ChatClockTurn } from './chat-clock.js';
import { openSchedulesDb } from './schedule-registry.js';
import { momentText, repeatText } from './schedule-words.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function world(): { open: () => Database } {
  const root = mkdtempSync(join(tmpdir(), 'chat-clock-'));
  roots.push(root);
  const path = join(root, 'schedules.db');
  return { open: () => openSchedulesDb(path) };
}
const JOB = { automationId: 'abc', title: '할 일 정리', prompt: '오늘 할 일을 정리해 줘', rule: '0 9 * * *', timezone: 'Asia/Seoul', session_id: 'chat-1' };
const kst = (text: string): Date => new Date(`${text}+09:00`);
const policy = chatClockPolicy();

function seat(open: () => Database, at: { now: Date }, stop = 'end_turn'): { clock: ChatClock; lines: Array<{ sessionId: string | null; text: string }> } {
  const lines: Array<{ sessionId: string | null; text: string }> = [];
  const turn: ChatClockTurn = async ({ sessionId, text }) => { lines.push({ sessionId, text }); return { sessionId: sessionId ?? 'new', stopReason: stop }; };
  return { clock: new ChatClock({ turn, openDb: open, now: () => at.now, policy }), lines };
}

test('runs once at its time, in the conversation it was asked in', async () => {
  const { open } = world();
  const at = { now: kst('2026-12-24T13:00:00') };
  let db = open(); setChatClockJob(db, JOB, at.now); db.close();
  const a = seat(open, at); const b = seat(open, at);
  expect(await a.clock.check()).toBe(0);
  at.now = kst('2026-12-25T09:00:01');
  // two services look at the same moment: one of them runs it
  const ran = await Promise.all([a.clock.check(), b.clock.check()]);
  expect(ran[0]! + ran[1]!).toBe(1);
  expect([...a.lines, ...b.lines]).toEqual([{ sessionId: 'chat-1', text: '자동 실행: 할 일 정리\n\n오늘 할 일을 정리해 줘' }]);
  expect(await a.clock.check()).toBe(0);
  db = open();
  expect(db.query('SELECT last_status, last_via, enabled FROM schedule_registry').get()).toEqual({ last_status: 'ok', last_via: 'tick', enabled: 1 });
  db.close();
});

test('missed while the computer was off: one run, said to be late', async () => {
  const { open } = world();
  const at = { now: kst('2026-12-24T13:00:00') };
  const db = open(); setChatClockJob(db, JOB, at.now); db.close();
  at.now = kst('2026-12-28T11:30:00');
  const { clock, lines } = seat(open, at);
  expect(await clock.check()).toBe(1);
  expect(lines[0]!.text).toContain('늦게 돌았습니다. 12월 28일 월요일 오전 9:00에 할 일이었는데');
  expect(lines[0]!.text).toContain('그 전에 지나간 3번은 하지 않습니다.');
  expect(await clock.check()).toBe(0);
  expect(lines).toHaveLength(1);
});

test('stopped: nothing runs, and the time it was stopped is not missed', async () => {
  const { open } = world();
  const at = { now: kst('2026-12-24T13:00:00') };
  let db = open(); const id = setChatClockJob(db, JOB, at.now); changeChatClockJob(db, id, 'disable', at.now); db.close();
  at.now = kst('2026-12-27T10:00:00');
  const { clock } = seat(open, at);
  expect(await clock.check()).toBe(0);
  db = open(); changeChatClockJob(db, id, 'enable', at.now); db.close();
  expect(await clock.check()).toBe(0);
  at.now = kst('2026-12-28T09:00:10');
  expect(await clock.check()).toBe(1);
  // stopped between the look and the claim
  db = open();
  const job = chatClockJobs(db)[0]!;
  const due = dueOf(job, kst('2026-12-29T09:00:10'), policy.late_after_min)!;
  changeChatClockJob(db, id, 'disable', at.now);
  expect(claimDue(db, id, due.due)).toBe(false);
  changeChatClockJob(db, id, 'delete');
  expect(chatClockJobs(db)).toEqual([]);
  db.close();
});

test('a run that did not end well is kept as an error, and a replaced conversation is remembered', async () => {
  const { open } = world();
  const at = { now: kst('2026-12-24T13:00:00') };
  let db = open(); setChatClockJob(db, { ...JOB, session_id: null }, at.now); db.close();
  at.now = kst('2026-12-25T09:00:01');
  await seat(open, at, 'cancelled').clock.check();
  db = open();
  expect(db.query('SELECT last_status, last_error FROM schedule_registry').get()).toEqual({ last_status: 'error', last_error: 'cancelled' });
  expect(chatClockJobs(db)[0]!.session_id).toBe('new');
  db.close();
});

test('a deleted conversation stops it, and nothing is written into a new one until the person starts it again', async () => {
  const { open } = world();
  const at = { now: kst('2026-12-24T13:00:00') };
  let db = open(); const id = setChatClockJob(db, JOB, at.now); db.close();
  const lines: Array<string | null> = [];
  const clock = new ChatClock({ turn: async ({ sessionId }) => { lines.push(sessionId); return { sessionId: 'fresh', stopReason: 'end_turn' }; }, openDb: open, now: () => at.now, policy, hasConversation: s => s === 'fresh' });
  at.now = kst('2026-12-25T09:00:01');
  expect(await clock.check()).toBe(0);
  db = open();
  expect(db.query('SELECT enabled, disabled_reason FROM schedule_registry').get()).toEqual({ enabled: 0, disabled_reason: 'conversation-gone' });
  changeChatClockJob(db, id, 'enable', at.now); db.close();
  at.now = kst('2026-12-26T09:00:01');
  expect(await clock.check()).toBe(1);
  expect(lines).toEqual([null]);
});

test('the AI has no allowance left: said once in the conversation, and not asked again before the next time', async () => {
  const { open } = world();
  const at = { now: kst('2026-12-24T13:00:00') };
  const db = open(); setChatClockJob(db, JOB, at.now); db.close();
  let asked = 0; const said: string[] = [];
  const clock = new ChatClock({ turn: async () => { asked++; throw Object.assign(new Error('Internal error'), { data: { failure: 'spent' } }); }, openDb: open, now: () => at.now, policy, note: (_id, text) => { said.push(text); } });
  at.now = kst('2026-12-25T09:00:01');
  await clock.check(); at.now = kst('2026-12-25T09:20:00'); await clock.check(); await clock.check();
  expect(asked).toBe(1);
  expect(said).toHaveLength(1);
  expect(said[0]).toContain('사용량을 다 썼습니다');
  expect(said[0]).toContain('다음 실행: 12월 26일 토요일 오전 9:00');
});

test('Stop ends a run on its way, and says nothing about a failure', async () => {
  const { open } = world();
  const at = { now: kst('2026-12-24T13:00:00') };
  const db = open(); const id = setChatClockJob(db, JOB, at.now);
  const said: string[] = [];
  const clock = new ChatClock({ turn: ({ sessionId, signal }) => new Promise(done => { signal!.addEventListener('abort', () => done({ sessionId: sessionId!, stopReason: 'cancelled' })); }), openDb: open, now: () => at.now, policy, note: (_id, text) => { said.push(text); } });
  at.now = kst('2026-12-25T09:00:01');
  const run = clock.check();
  changeChatClockJob(db, id, 'disable', at.now); db.close();
  expect(await run).toBe(1);
  expect(said).toEqual([]);
});

test('no more than the policy allows are on at once; starting one again counts too', () => {
  const { open } = world();
  const db = open();
  for (let i = 0; i < policy.max_on; i++) setChatClockJob(db, { ...JOB, automationId: `a${i}` });
  expect(() => setChatClockJob(db, { ...JOB, automationId: 'more' })).toThrow(TOO_MANY_ON);
  setChatClockJob(db, { ...JOB, automationId: 'a1' }); // one that is on already
  changeChatClockJob(db, 'chat-a0', 'disable');
  setChatClockJob(db, { ...JOB, automationId: 'more' });
  expect(() => changeChatClockJob(db, 'chat-a0', 'enable')).toThrow(TOO_MANY_ON);
  db.close();
});

test('an Automation may read and search, and nothing else', () => {
  for (const ok of ['Read', 'WebSearch', 'functions.Grep']) expect(automationMayUse(ok, false)).toBe(true);
  for (const no of ['Bash', 'Write', 'app_deploy', 'creative_generate', 'elanous-studio__gen3d', 'BrowserNavigate', 'schedule_manage', 'propose_schedule', 'convene_organ', 'a_tool_added_later']) expect(automationMayUse(no, false)).toBe(false);
  expect(automationMayUse('convene_organ', true)).toBe(true);
  expect(automationMayUse('app_deploy', true)).toBe(false);
});

test('a service that ended in the middle: the row still says running and the work is not begun again', () => {
  const { open } = world();
  const db = open(); const id = setChatClockJob(db, JOB, kst('2026-12-24T13:00:00'));
  const due = kst('2026-12-25T09:00:00').toISOString();
  expect(claimDue(db, id, due, kst('2026-12-25T09:00:01'))).toBe(true);
  expect(db.query('SELECT last_status FROM schedule_registry').get()).toEqual({ last_status: 'running' });
  expect(dueOf(chatClockJobs(db)[0]!, kst('2026-12-25T09:05:00'), policy.late_after_min)).toBeNull();
  db.close();
});

test('the computer moved to another time zone: it keeps the zone it was set in', () => {
  const zone = process.env.TZ;
  const { open } = world();
  try {
    process.env.TZ = 'Australia/Brisbane';
    const db = open(); setChatClockJob(db, JOB, kst('2026-12-24T13:00:00'));
    const job = chatClockJobs(db)[0]!;
    expect(dueOf(job, kst('2026-12-25T08:59:59'), policy.late_after_min)).toBeNull();
    expect(dueOf(job, kst('2026-12-25T09:00:00'), policy.late_after_min)?.due).toBe(kst('2026-12-25T09:00:00').toISOString());
    db.close();
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

test('words for the times in both languages', () => {
  expect(repeatText('0 9 * * 1', true)).toBe('매주 월요일 오전 9:00');
  expect(repeatText('30 16 * * *', true)).toBe('매일 오후 4:30');
  expect(repeatText('0 9 * * 1', false)).toBe('Every Monday 9:00 AM');
  expect(repeatText('*/5 * * * *', true)).toBeNull();
  expect(momentText('2026-12-28T00:00:00.000Z', true, 'Asia/Seoul')).toBe('12월 28일 월요일 오전 9:00');
  expect(momentText('2026-12-28T00:00:00.000Z', false, 'Asia/Seoul')).toBe('Monday, December 28 at 9:00 AM');
  const job = { id: 'x', title: 'Report', prompt: 'Write it', rule: '0 9 * * *', timezone: 'Asia/Seoul', session_id: null, organ: 0, since: '', last_due: null };
  expect(runLine({ job, due: '2026-12-28T00:00:00.000Z', skipped: 1, late: true })).toContain('The 1 earlier run missed before it will not be done.');
});

test('bot automation stop aborts only owned jobs and does not resume them implicitly', async () => {
  const { stopBotAutomations } = await import('./chat-clock.js');
  const { open } = world();
  const at = { now: kst('2026-12-24T13:00:00') };
  let db = open();
  const owned = setChatClockJob(db, { ...JOB, automationId: 'owned' }, at.now);
  const unrelated = setChatClockJob(db, { ...JOB, automationId: 'ordinary' }, at.now);
  db.close();
  at.now = kst('2026-12-25T09:00:01');
  const started: string[] = [];
  const clock = new ChatClock({ openDb: open, now: () => at.now, policy, turn: ({ jobId, sessionId, signal }) => {
    started.push(jobId);
    if (jobId === unrelated) return Promise.resolve({ sessionId: sessionId!, stopReason: 'end_turn' });
    return new Promise(done => signal!.addEventListener('abort', () => done({ sessionId: sessionId!, stopReason: 'cancelled' }), { once: true }));
  } });
  const running = clock.check();
  expect(started.sort()).toEqual([owned, unrelated].sort());
  db = open();
  stopBotAutomations(db, [owned]);
  db.close();
  expect(await running).toBe(2);
  db = open();
  expect(db.query('SELECT id, enabled FROM schedule_registry ORDER BY id').all()).toEqual([{ id: unrelated, enabled: 1 }, { id: owned, enabled: 0 }]);
  changeChatClockJob(db, owned, 'enable', at.now);
  db.close();
  at.now = kst('2026-12-26T09:00:01');
  // This time the callback is not needed; check that explicit enable was required.
  db = open();
  expect(chatClockJobs(db).map(job => job.id).sort()).toEqual([owned, unrelated].sort());
  db.close();
});

test('bot automation stop fails rather than silently ignoring unsupported scheduler ownership', async () => {
  const { stopBotAutomations } = await import('./chat-clock.js');
  const { open } = world(); const db = open();
  expect(() => stopBotAutomations(db, ['missing'])).toThrow();
  db.close();
});

test('unsupported bot automation leaves every known job unchanged', async () => {
  const { stopBotAutomations } = await import('./chat-clock.js');
  const { open } = world(); const db = open();
  const id = setChatClockJob(db, { ...JOB, automationId: 'valid' });
  expect(() => stopBotAutomations(db, [id, 'missing'])).toThrow('Unsupported bot automation');
  expect(db.query('SELECT enabled FROM schedule_registry WHERE id = ?').get(id)).toEqual({ enabled: 1 });
  db.close();
});
