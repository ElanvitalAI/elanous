// What each part of Elanous says to the door.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DecisionCardService } from '../decisions/decision-cards.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import type { RoomMessage } from '../rooms/room-ledger.js';
import type { SessionMeta } from '../session/index.js';
import { notifyExecRequestTransition } from '../web-push/notify-exec-request.js';
import { notifyAgentTurnEnd } from '../web-push/notify-turn-end.js';
import { askStamper } from '../work-canvas/hitl.js';
import { approvalWaits, isAppChat } from './chat-notices.js';
import { decisionNotices } from './decision-notices.js';
import { roomNotices } from './room-notices.js';
import { trialDoor } from './trial-door.js';

let dir = '', t: ReturnType<typeof trialDoor>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'notice-hooks-')); t = trialDoor(dir); });
afterEach(() => { t.close(); rmSync(dir, { recursive: true, force: true }); });

test('an answer calls; a stopped or empty one does not', async () => {
  await notifyAgentTurnEnd({ sessionId: 's/1', finalText: '계좌 110-222-333333', stopReason: 'aborted' });
  await notifyAgentTurnEnd({ sessionId: 's/1', finalText: ' \n' });
  expect(t.door.list()).toEqual([]);
  await notifyAgentTurnEnd({ sessionId: 's/1', finalText: '계좌 110-222-333333' });
  expect(t.door.list()).toMatchObject([{ key: 'chat:s/1', kind: 'answer_done', url: '/app/chat/?session=s%2F1' }]);
});

test('machine runs, members, terminals and chats answered elsewhere call nobody', () => {
  const chat = { title: '포스터', source: 'pwa' } as SessionMeta;
  expect(isAppChat(chat)).toBe(true);
  for (const change of [{ title: 'mission:x' }, { origin: 'harness' }, { ownerMemberId: 'm' }, { ownerUnknown: true }, { source: 'telegram' }, { source: 'tui' }, { source: 'cli', sourceSource: 'declared' }] as Partial<SessionMeta>[])
    expect(isAppChat({ ...chat, ...change })).toBe(false);
});

test('an approval waits in the list; only a file change is answered there; it is over when it is answered in the chat', () => {
  const said: boolean[] = [], ask = { sessionId: 's', toolCallId: '1', toolName: 'Edit', args: { file_path: '/shop/menu.md' }, answer: (yes: boolean) => { said.push(yes); } };
  const over = approvalWaits(ask);
  expect(t.door.list()).toMatchObject([{ key: 'approval:1', name: 'menu.md', waits: true, answers: true }]);
  over();
  expect(t.door.waiting()).toBe(0);
  approvalWaits({ ...ask, toolCallId: '2', toolName: 'Bash' });
  expect(t.door.list()).toMatchObject([{ key: 'approval:2', answers: false }]);
  approvalWaits({ ...ask, toolCallId: '3', args: { patch: '…' } }); // which file it is cannot be said: open the chat
  expect(t.door.list().find(one => one.key === 'approval:3')?.answers).toBe(false);
  expect(said).toEqual([]);
});

test('a task says done, failed or waiting, and opens a page that exists', async () => {
  const task = { id: 'r', text: '블로그 글 올리기', from: 'running' as const, pendingApprovals: 0 };
  await notifyExecRequestTransition({ ...task, to: 'running' });
  expect(t.door.list()).toEqual([]);
  await notifyExecRequestTransition({ ...task, to: 'running', pendingApprovals: 1 });
  expect(t.door.list()).toMatchObject([{ kind: 'task_waiting', url: '/app/headquarters/', waits: true }]);
  await notifyExecRequestTransition({ ...task, to: 'done' });
  expect(t.door.list()).toMatchObject([{ key: 'exec-r', kind: 'task_done', url: '/app/home/', name: '블로그 글 올리기', waits: false }]);
});

test('a decision waits once, is told again two hours before its end, and is over when it is decided anywhere', async () => {
  let now = new Date();
  const ledger = new DecisionLedger({ stateDir: dir, now: () => now, pointToBus: () => undefined, resolveVersion: () => ({ released: '0', dev: '0', codename: null }) });
  const service = new DecisionCardService({ ledger, transport: decisionNotices(ledger, () => now), ownerIds: [], signer: null, now: () => now });
  const raise = (title: string, hours: number) => ledger.raise({ title, category: 'scope', scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'A', consequence: 'a' }, { key: 'b', label: 'B', consequence: 'b' }],
    recommendation: { option: 'a', why: 'w' }, raisedBy: { agent: 'sim' }, dueAt: new Date(now.getTime() + hours * 3_600_000).toISOString() });
  await service.tick();
  now = new Date(now.getTime() + 1000);
  const soon = raise('흙 주문', 10), later = raise('간판 색', 100);
  await service.tick(); await service.tick();
  expect(Object.fromEntries(t.door.list().map(one => [one.name, one.kind]))).toEqual({ '흙 주문': 'decision', '간판 색': 'decision_later' });
  now = new Date(now.getTime() + 8.5 * 3_600_000);
  await service.tick();
  expect(t.door.list().find(one => one.name === '흙 주문')!.kind).toBe('decision_soon');
  ledger.decide(soon.id, 'a', { kind: 'human' }); ledger.withdraw(later.id, 'x');
  await service.tick();
  expect(t.door.waiting()).toBe(0);
});

test('a room calls its owner for a mention, a question and an answer to them; not for bots among themselves', () => {
  let say: (message: RoomMessage, room: never) => void = () => undefined;
  roomNotices({ onMessage: ((run: typeof say) => { say = run; return { dispose() {} }; }) as never }, 'human:me');
  const room = { id: 'r1', title: '가을 전시', members: new Map([['human:me', {}]]) } as never;
  const line = (change: Partial<RoomMessage>) => { say({ id: Math.random().toString(), from: 'bot', fromKind: 'agent', ...change } as RoomMessage, room); return t.door.list()[0]?.kind; };
  expect(line({})).toBeUndefined();
  expect(line({ to: ['other'] })).toBeUndefined();
  expect(line({ from: 'kim', fromKind: 'human' })).toBeUndefined();
  line({ id: 'mine', from: 'human:me', fromKind: 'human' });
  expect(line({ replyTo: 'mine' })).toBe('room_done');
  expect(line({ from: 'kim', fromKind: 'human', to: ['human:me'] })).toBe('room_called');
  expect(t.door.list()).toMatchObject([{ key: 'room:r1', name: '가을 전시', url: '/app/rooms/?room=r1' }]);
});

/** The real service worker of the app: what opens when the notice is pressed. */
async function press(payload: unknown): Promise<string | undefined> {
  const pwa = resolve(import.meta.dir, '../../apps/pwa'), heard = new Map<string, (event: unknown) => void>(), waits: Promise<unknown>[] = [];
  let shown: Record<string, unknown> | undefined, opened: string | undefined;
  const self = { addEventListener: (name: string, run: (event: unknown) => void) => heard.set(name, run), navigator: { language: 'ko' }, location: { origin: 'https://phone.invalid' },
    registration: { scope: 'https://phone.invalid/app/', showNotification: async (_title: string, options: Record<string, unknown>) => { shown = options; }, getNotifications: async () => [] },
    clients: { matchAll: async () => [], openWindow: async (url: string) => { opened = url; } } };
  new Function('self', 'importScripts', readFileSync(join(pwa, 'public/sw.js'), 'utf8'))(self, () => undefined);
  const waitUntil = (one: Promise<unknown>) => { waits.push(one); };
  heard.get('push')!({ data: { json: () => payload, text: () => JSON.stringify(payload) }, waitUntil });
  await Promise.all(waits);
  heard.get('notificationclick')!({ notification: { data: shown?.data, close: () => undefined }, action: '', waitUntil });
  await Promise.all(waits);
  expect(existsSync(join(pwa, 'src', new URL(opened ?? '/', self.location.origin).pathname, 'page.tsx'))).toBe(true);
  return opened;
}

test('a pressed decision opens where it is answered: an elan\'s on the Work board of its organ, any other on Home', async () => {
  const now = () => new Date(), dueAt = new Date(Date.now() + 3_600_000).toISOString();
  const ledger = new DecisionLedger({ stateDir: dir, now, pointToBus: () => undefined, resolveVersion: () => ({ released: '0', dev: '0', codename: null }) });
  const service = new DecisionCardService({ ledger, transport: decisionNotices(ledger, now), ownerIds: [], signer: null, now });
  await service.tick();
  const elan = askStamper({ ledger, now })({ v: 1, at: now().toISOString(), organ: 'kd event', gen: 1, seq: 1, type: 'human.needed', node: 'booth', tier: 'first_class', dueAt, ask: '부스 그림을 이걸로 할까요?', options: ['네', '아니요'] })?.decisionId as string;
  const plain = ledger.raise({ title: '흙 주문', category: 'scope', scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'A', consequence: 'a' }, { key: 'b', label: 'B', consequence: 'b' }],
    recommendation: { option: 'a', why: 'w' }, raisedBy: { agent: 'sim' }, dueAt }).id;
  await service.tick();
  const wanted = { [`decision-${elan}`]: `/app/work/?organ=kd%20event&decision=${elan}`, [`decision-${plain}`]: `/app/home/?decision=${plain}` };
  expect(Object.fromEntries(t.door.list().map(one => [one.key, one.url]))).toEqual(wanted); // the bell and the computer's notice open this address
  await t.pass();
  const pressed: Record<string, string | undefined> = {};
  for (const { payload } of t.sent) pressed[payload.tag!] = await press(payload);
  expect(pressed).toEqual(wanted);
});
