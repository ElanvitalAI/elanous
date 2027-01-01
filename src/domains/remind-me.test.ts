import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolSurface } from '../boot/daemon-tools/index.js';
import { createEventRulesApi, endEventRulesApi, eventRulesForChat, wakeEventRules } from '../nexus/api/event-rules.js';
import * as notices from '../notices/notice-door.js';
import { resolveTurnRoutePin } from '../plugins/core/turn-route-pin.js';
import { buildToolTraceMessage } from '../session/chat.js';
import { CORE_TOOL_SPECS } from './core-tools.js';
import { remindMe } from './remind-me.js';

test('chat creates and undoes a private phone reminder through the owner door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'remind-chat-'));
  const api = createEventRulesApi({ dir: root, root, now: () => Date.parse('2027-01-01T00:00:00Z'), hands: {} as never });
  try {
    expect(CORE_TOOL_SPECS.some(spec => spec.name === 'remind_me')).toBe(true);
    const args = { action: 'create', name: 'passport private line', time: '09:00', date: '2027-01-02' };
    const env = { door: api, zone: 'Asia/Seoul', phones: 1 }, now = new Date('2027-01-01T00:00:00Z');
    const result = await remindMe(args, env, now) as { id: string; target: string; undo: boolean };
    expect(result).toMatchObject({ target: 'phone', undo: true });
    expect(result.id).toBeTruthy();
    expect(JSON.stringify(buildToolTraceMessage('remind_me', args, result))).not.toContain(args.name);
    const undone = await remindMe({ action: 'undo', id: result.id }, env) as { error?: string };
    expect(undone.error).toBeUndefined();
  } finally {
    api.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('«내일 9시에 알려 줘» in the ordinary chat: the tool is there, no other road takes the line, and the reminder is really kept', async () => {
  const root = mkdtempSync(join(tmpdir(), 'remind-ordinary-'));
  const door = spyOn(notices, 'noticeDoor').mockReturnValue({ settings: () => ({ phoneZone: 'Asia/Seoul' }), phonesHere: () => 1 } as never);
  try {
    endEventRulesApi(); wakeEventRules({ home: root, root, work: () => '' });
    const chat = toolSurface('chat');
    expect(resolveTurnRoutePin('내일 9시에 알려 줘', chat.specs)).toBeUndefined();
    const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
    const made = JSON.stringify(await chat.dispatch('remind_me', { action: 'create', name: 'a private line', time: '09:00', in_days: 1 }, { sessionId: 'an-ordinary-chat' } as never));
    expect(made).toContain(tomorrow); expect(made).toContain('undo'); expect(made).not.toContain('error');
    const kept = await (await eventRulesForChat()!.owner(new Request('http://localhost/v1/event-rules'))).json() as { rules: { time: string; date: string; target: string }[] };
    expect(kept.rules).toMatchObject([{ time: '09:00', date: tomorrow, target: 'phone' }]);
  } finally { endEventRulesApi(); door.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});

test('the day is counted by the phone, not by this computer and not by the chat', async () => {
  const root = mkdtempSync(join(tmpdir(), 'remind-day-')), now = new Date('2026-12-31T16:30:00Z'); // 01:30 on 1 January in Seoul, 31 December elsewhere
  const api = createEventRulesApi({ dir: root, root, now: () => now.getTime(), hands: {} as never }), ask = (zone: string, args: object) => remindMe({ action: 'create', name: 'a line', time: '09:00', ...args }, { door: api, zone, phones: 1 }, now);
  try {
    expect(await ask('Asia/Seoul', { in_days: 1 })).toMatchObject({ date: '2027-01-02' });
    expect(await ask('America/New_York', { in_days: 1 })).toMatchObject({ date: '2027-01-01' });
    expect(await ask('Asia/Seoul', {})).toEqual({ error: 'day-needed', today: '2027-01-01', weekday: 'Friday' });
    expect(await ask('Asia/Seoul', { in_days: -1 })).toMatchObject({ error: 'in_days' });
    expect(await ask('Asia/Seoul', { days: [1, 2] })).toMatchObject({ days: [1, 2] });
  } finally { api.stop(); rmSync(root, { recursive: true, force: true }); }
});

/** A door whose clock and rounds the test turns: what is due rings into `rang`. */
function phoneAt(start: string) {
  const root = mkdtempSync(join(tmpdir(), 'remind-minutes-'));
  let now = Date.parse(start), here: string | null = null;
  const rang: string[] = [], api = createEventRulesApi({ dir: root, root, now: () => now, phoneZone: () => here, hands: { notify: (rule: { name: string }) => { rang.push(rule.name); } } as never });
  return { rang, travel: (zone: string) => { here = zone; }, ask: (zone: string, args: object) => remindMe({ action: 'create', name: 'a line', ...args }, { door: api, zone, phones: 1 }, new Date(now)),
    rules: async () => ((await (await api.owner(new Request('http://localhost/v1/event-rules'))).json()) as { rules: { at?: number; time: string; date: string }[] }).rules, end: () => { api.stop(); rmSync(root, { recursive: true, force: true }); }, go: async (at: string) => { now = Date.parse(at); api.wake(); await Bun.sleep(30); } }; // wait-reason: the round goes on behind the call
}

test('«in 30 minutes» is counted from now on the clock of the phone, over midnight too, and never rings early', async () => {
  const phone = phoneAt('2026-12-31T14:50:20Z'); // 23:50:20 in Seoul
  try {
    expect(await phone.ask('Asia/Seoul', { in_minutes: 30 })).toMatchObject({ date: '2027-01-01', time: '00:21', today: '2026-12-31', weekday: 'Friday' });
    expect((await phone.rules())[0]!.at).toBe(Date.parse('2026-12-31T15:21:00Z'));
    expect(await phone.ask('Asia/Seoul', { in_minutes: 1 })).toMatchObject({ date: '2026-12-31', time: '23:52' });
    expect(await phone.ask('Asia/Seoul', { in_minutes: 10_080 })).toMatchObject({ date: '2027-01-07', time: '23:51' });
  } finally { phone.end(); }
});

test('over a change of the clocks thirty minutes stay thirty minutes, also in the hour that comes twice', async () => {
  // New York, 1 November 2026: 01:59 summer time is followed by 01:00 winter time.
  const autumn = phoneAt('2026-11-01T05:45:00Z'), spring = phoneAt('2026-03-08T06:45:00Z');
  try {
    expect(await autumn.ask('America/New_York', { in_minutes: 30 })).toMatchObject({ date: '2026-11-01', time: '01:15' }); // asked at 01:45, and it is the second 01:15
    expect((await autumn.rules())[0]!.at).toBe(Date.parse('2026-11-01T06:15:00Z'));
    await autumn.go('2026-11-01T06:14:59Z'); expect(autumn.rang).toEqual([]);
    await autumn.go('2026-11-01T06:15:00Z'); await autumn.go('2026-11-01T06:16:00Z'); expect(autumn.rang).toEqual(['a line']); // once
    expect(await spring.ask('America/New_York', { in_minutes: 30 })).toMatchObject({ date: '2026-03-08', time: '03:15' }); // 02:00 to 03:00 does not exist that night
    expect((await spring.rules())[0]!.at).toBe(Date.parse('2026-03-08T07:15:00Z'));
  } finally { autumn.end(); spring.end(); }
});

test('a phone that crosses the date line right after it rang does not ring twice', async () => {
  const phone = phoneAt('2026-12-31T06:00:00Z');
  try {
    phone.travel('Asia/Seoul'); // 15:00 on 31 December
    await phone.ask('Asia/Seoul', { in_minutes: 30 });
    await phone.go('2026-12-31T06:30:00Z');
    for (let i = 0; i < 100 && !phone.rang.length; i++) await Bun.sleep(20); // wait-reason: the ring is handed over in the background
    expect(phone.rang).toEqual(['a line']);
    phone.travel('Pacific/Kiritimati'); // there the same moment is 1 January
    await phone.go('2026-12-31T06:31:00Z'); await Bun.sleep(300); expect(phone.rang).toEqual(['a line']);
    phone.travel('Pacific/Honolulu');
    await phone.go('2026-12-31T06:32:00Z'); await Bun.sleep(300); expect(phone.rang).toEqual(['a line']);
  } finally { phone.end(); }
});

test('every number that is no plain «soon» is refused in words, and nothing is set', async () => {
  const phone = phoneAt('2026-12-31T06:00:00Z');
  try {
    for (const wrong of [0, -5, 1.5, 10_081, 1e300, Number.NaN, Number.POSITIVE_INFINITY, '30', true, []]) expect([String(wrong), await phone.ask('Asia/Seoul', { in_minutes: wrong })]).toEqual([String(wrong), { error: 'in_minutes', allowed: 'whole minutes from 1 to 10080' }]);
    for (const wrong of [-1, 0.5, 3_661, 1e300, Number.NaN, '1']) expect(await phone.ask('Asia/Seoul', { time: '09:00', in_days: wrong })).toMatchObject({ error: 'in_days', allowed: 'whole days from 0 to 3660' });
    expect(await phone.ask('Asia/Seoul', { in_minutes: 30, time: '09:00' })).toMatchObject({ error: 'minutes-or-day' });
    expect(await phone.ask('Asia/Seoul', { in_days: 0, time: '09:00' })).toEqual({ error: 'already-past', today: '2026-12-31', now: '15:00' });
    expect(await phone.rules()).toEqual([]);
    expect(await phone.ask('Asia/Seoul', { time: '09:00', in_days: 3_660 })).toMatchObject({ date: '2037-01-07' });
  } finally { phone.end(); }
});

test('«take the dentist back» without an id: the ones that are set are named to the chat, and their words are not kept in the record', async () => {
  const phone = phoneAt('2026-12-31T06:00:00Z');
  try {
    const { id } = await phone.ask('Asia/Seoul', { name: 'a private line', time: '14:00', in_days: 3 }) as { id: string };
    const told = await phone.ask('Asia/Seoul', { action: 'undo' });
    expect(told).toMatchObject({ undone: false, reminders: [{ id, name: 'a private line', time: '14:00', date: '2027-01-03' }] });
    const row = JSON.stringify(buildToolTraceMessage('remind_me', { action: 'undo' }, told));
    expect(row).toContain(id); expect(row).not.toContain('a private line');
    expect(await phone.ask('Asia/Seoul', { action: 'undo', id })).not.toHaveProperty('error');
    expect(await phone.rules()).toEqual([]);
  } finally { phone.end(); }
});

test('a line that wants to be told something at a time goes to the reminder, not to an Automation', () => {
  const specs = toolSurface('chat').specs, road = (line: string) => resolveTurnRoutePin(line, specs)?.tool.name;
  for (const line of ['내일 9시에 물 마시라고 알려 줘', '3일 뒤 오후 2시에 치과 간다고 알려 줘', '매주 월요일 아침에 쓰레기 버리라고 해 줘', '30분 뒤에 빨래 꺼내라고 알려 줘', 'Remind me to call mum tomorrow at 9am']) expect([line, road(line)]).toEqual([line, 'remind_me']);
  for (const line of ['매주 월요일 9시에 이 일을 해줘: 부스 준비 상황 정리', 'Every day at 08:30 summarize the news']) expect([line, road(line)]).toEqual([line, 'propose_schedule']);
  for (const line of ['내일 회의에서 뭐라고 해야 하는지 알려 줘', '고객에게 내일 늦는다고 알려 줘', '9시에 물 마시라고 알려 주는 앱 만들어 줘']) expect([line, road(line)]).not.toEqual([line, 'remind_me']);
});

test('work before the telling is no reminder: it goes to the Automation, as before', () => {
  const specs = toolSurface('chat').specs, road = (line: string) => resolveTurnRoutePin(line, specs)?.tool.name;
  for (const line of ['매일 9시에 약 먹으라고 알려 줘', '내일 3시에 회의 있다고 알려 줘', '매주 월요일 9시에 쓰레기 버리라고 알려 줘', '30분 뒤에 빨래 꺼내라고 알려 줘', '내일 9시에 보고서 확인하라고 알려 줘', '내일 아침에 자료 정리해야 한다고 알려 줘',
    '오늘 저녁에 라면 먹으라고 알려 줘', '매일 저녁 9시에 가스 확인해 보라고 알려 줘', '금요일 9시에 부모님께 전화하라고 알려 줘', 'remind me to check the report tomorrow at 9am']) expect([line, road(line)]).toEqual([line, 'remind_me']);
  for (const line of ['매일 9시에 날씨를 검색해서 비가 온다고 알려 줘', '매일 9시에 비가 온다고 알려 줘', '매일 9시에 환율 확인해서 얼마라고 알려 줘', '매일 9시에 메일 온 거 요약해서 뭐가 왔다고 알려 줘', '매일 9시에 메일 온 거 요약해서 알려 줘', '매일 8시에 비가 오면 우산 챙기라고 알려 줘',
    '매일 9시에 두 가격을 비교해서 싸다고 알려 줘', '매일 9시에 뉴스 읽고 중요한 게 있다고 알려 줘', '매일 9시에 일정 보고 바쁘다고 알려 줘', '매일 9시에 서버 접속해서 살아 있다고 알려 줘', '매일 9시에 재고 확인한 뒤 주문하라고 알려 줘', 'every day at 9am check the weather and remind me to take an umbrella'])
    expect([line, road(line)]).toEqual([line, 'propose_schedule']);
  // Once, and not every day: no reminder either, and the ordinary chat takes it.
  for (const line of ['내일 9시에 날씨 검색해서 비가 온다고 알려 줘', 'If it rains tomorrow morning remind me to take an umbrella']) expect([line, road(line)]).not.toEqual([line, 'remind_me']);
});
