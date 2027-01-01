import { expect, test } from 'bun:test';
import { greeting, healthStrip, projectStatus, routeHint, stepLabel, subscriptionRows, summaryLine, workingNow, workSession, type HomeBody } from './desktop-home';
import { screenWords } from './screen-words';
import { DESKTOP_MENU_TREE } from './desktop-menu-tree';

// DESKTOP-HOME-FIRST-SCREEN — expected strings are written out (rule 11).

const work = (id: string, since: string, kind: 'worker' | 'elan' = 'worker') => ({ id, kind, title: id, step: 'working', body: kind, since, needsYou: false });
const body = (decisions: number, workers: ReturnType<typeof work>[], elans: ReturnType<typeof work>[] = [], failed = false): HomeBody => ({
  ok: true,
  at: '2026-12-03T14:00:00.000Z',
  needsYou: { source: 'decisions', ok: true, items: [], total: decisions },
  working: {
    workers: failed ? { source: 'worker-registry', ok: false, items: [], total: 0, error: 'down' } : { source: 'worker-registry', ok: true, items: workers, total: workers.length },
    elans: { source: 'elan-ledger', ok: true, items: elans, total: elans.length },
  },
  noticed: { source: null, cell: 'DESKTOP-NOTICED-CROSS-PROJECT', ok: true, items: [], total: 0 },
});

test('summary line: synthetic state (2 decisions · 3 moving) and the quiet state', () => {
  const busy = body(2, [work('a', '2026-12-03T13:00:00Z'), work('b', '2026-12-03T13:30:00Z')], [work('e', '2026-12-03T13:10:00Z', 'elan')]);
  expect(summaryLine(busy, 0)).toBe('3 things are moving. 2 need a decision from you. Nothing is broken.');
  expect(summaryLine(body(1, [work('a', '2026-12-03T13:00:00Z')]), 1)).toBe('1 thing is moving. 1 needs a decision from you. 1 thing needs a look.');
  expect(summaryLine(body(0, []), 0)).toBe('Nothing is running. Tell Elanous what to do.');
  expect(workingNow(busy).map((item) => item.id)).toEqual(['b', 'e', 'a']);
});

test('only an observed conversation can be opened', () => {
  const item = { ...work('w', '2026-12-03T13:00:00Z'), sessionId: 'chat-1' };
  expect(workSession(item, [{ id: 'chat-1', updatedAt: '2026-12-03T13:00:00Z' }])).toBe('chat-1');
  expect(workSession(item, [{ id: 'other', updatedAt: '2026-12-03T13:00:00Z' }])).toBeNull();
  expect(workSession(item, [])).toBeNull();
});

test('summary does not mistake an unavailable work source for an idle system', () => {
  expect(summaryLine(body(0, [], [], true), 1)).toBe('Some activity could not be checked. Nothing needs you. 1 thing needs a look.');
  const unavailableDecisions = body(0, []);
  unavailableDecisions.needsYou = { source: 'decisions', ok: false, items: [], total: 0, error: 'down' };
  expect(summaryLine(unavailableDecisions, 1)).toBe('Nothing is moving. Decisions could not be checked. 1 thing needs a look.');
});

test('a Korean person reads every line of Home in Korean', () => {
  const ko = (text: string, values?: Record<string, string | number>) => screenWords(text, true, values);
  const busy = body(2, [work('a', '2026-12-03T13:00:00Z')]);
  expect(summaryLine(busy, 0, ko)).toBe('1가지 일을 하고 있습니다. 정해 주실 일이 2건 있습니다. 문제가 없습니다.');
  expect(summaryLine(body(0, []), 0, ko)).toBe('지금 하는 일이 없습니다. 할 일을 말해 주세요.');
  expect([3, 9, 14, 21].map((hour) => ko(greeting(hour)))).toEqual(['늦은 밤이네요.', '좋은 아침입니다.', '좋은 오후입니다.', '좋은 저녁입니다.']);
  expect(healthStrip(null, null, 15, 'refused', ko)[0]!.label).toBe('엘라누스에 연결되지 않습니다');
  expect([stepLabel('3 organs', ko), stepLabel('2/5', ko), stepLabel('working', ko)]).toEqual(['맡은 일 3개', '2/5', '작업 중']);
  expect(ko(routeHint([], [], undefined, 0, 1).reason)).toBe('아직 프로젝트가 없습니다. 폴더를 열면 추가됩니다');
});

test('greeting follows the clock', () => {
  expect([3, 9, 14, 21].map(greeting)).toEqual(['Working late.', 'Good morning.', 'Good afternoon.', 'Good evening.']);
});

test('health strip: Elanous, each subscription window, panels that failed', () => {
  const usage = [
    { provider: 'codex', account: '계정 1', subscription: { status: 'available' as const, remainingPercent: 64.4 } },
    { provider: 'codex', account: '계정 2', subscription: { status: 'available' as const, remainingPercent: 9 } },
    { provider: 'claude', account: '계정', subscription: { status: 'available' as const, remainingPercent: 80 } },
    { provider: 'openrouter', account: '계정', subscription: { status: 'unavailable' as const, reason: 'not-a-subscription' } },
  ];
  expect(subscriptionRows(usage)).toEqual([{ name: 'Codex 1', percent: 64 }, { name: 'Codex 2', percent: 9 }, { name: 'Claude', percent: 80 }]);
  expect(healthStrip(body(0, [], [], true), usage, 15).map((item) => `${item.label}:${item.status}`)).toEqual([
    'Elanous is running:ok', 'Codex 1 64% left:ok', 'Codex 2 9% left:need', 'Claude 80% left:ok', '1 panel could not load:need',
  ]);
  expect(healthStrip(null, null, 15, 'loading').map((item) => `${item.label}:${item.status}`)).toEqual(['Looking at what is going on…:idle']);
  expect(healthStrip(null, null, 15, 'refused').map((item) => `${item.label}:${item.status}`)).toEqual(['Can\'t reach Elanous:need']);
  expect(healthStrip(null, null, 15).map((item) => `${item.label}:${item.status}`)).toEqual(['Can\'t reach Elanous:need']);
});

test('the composer goes to the project of the newest recent conversation unless the person picks', () => {
  const projects = [{ id: 'p1', name: 'Website' }, { id: 'p2', name: 'Lecture notes' }];
  const now = Date.parse('2026-12-03T14:00:00Z');
  const day = 86_400_000;
  const sessions = [
    { projectId: 'p2', updatedAt: '2026-12-03T10:00:00Z' },
    { projectId: 'p1', updatedAt: '2026-12-03T13:00:00Z' },
    { updatedAt: '2026-12-03T13:59:00Z' },
  ];
  expect(routeHint(projects, sessions, undefined, now, day)).toEqual({ projectId: 'p1', label: 'Website', reason: 'your latest conversation is there' });
  expect(routeHint(projects, sessions, 'p2', now, day)).toEqual({ projectId: 'p2', label: 'Lecture notes', reason: 'you picked this project' });
  expect(routeHint(projects, sessions, null, now, day)).toEqual({ projectId: null, label: 'Chat', reason: 'you picked no project' });
  expect(routeHint(projects, sessions, undefined, now + 2 * day, day)).toEqual({ projectId: null, label: 'Chat', reason: 'no recent project conversation' });
  expect(routeHint([], [], undefined, now, day)).toEqual({ projectId: null, label: 'Chat', reason: 'no project yet — open a folder to add one' });
});

test('project rows reflect live turns and give waiting precedence', () => {
  expect(projectStatus([{ turn: 'running' }])).toEqual({ status: 'running', word: 'working' });
  expect(projectStatus([{ turn: 'running' }, { turn: 'waiting-for-you' }])).toEqual({ status: 'need', word: 'Needs your answer' });
  expect(projectStatus([{ turn: null }])).toEqual({ status: 'idle', word: 'idle' });
  expect(projectStatus([])).toEqual({ status: 'idle', word: 'idle' });
});

test('the Home numbers come from the menu-tree policy', () => {
  expect(DESKTOP_MENU_TREE.home).toEqual({ needsYouMax: 3, workingMax: 6, lowSubscriptionPercent: 15, routeRecentMs: 86_400_000, projectActiveMs: 600_000 });
});
