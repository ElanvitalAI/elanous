import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindSessionProject } from '../project/session-context.js';
import { handleSessionsStorePatch } from '../nexus/api/sessions-store.js';
import { appendMessage, attachDiscordBinding, attachTelegramBinding, createSession, deleteSession, forkSessionById, listSessions, rewriteSessionMessages, setCliBinding, subscribeSession, updateSessionMeta, type CreateSessionOpts } from './index.js';
import { endProgramChats, ONE_CALL_ENV, programChat, takeOneCall } from './program-chats.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'program-chats-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const DAY = 86_400_000, now = Date.now();
const chat = (opts: CreateSessionOpts, days: number, ...said: string[]): string => {
  const { id } = createSession(opts, root), ts = new Date(now - days * DAY).toISOString();
  for (const content of said) { appendMessage(id, { role: 'user', content, ts }, root); appendMessage(id, { role: 'assistant', content: 'ok', ts }, root); }
  updateSessionMeta(id, (meta) => { meta.updatedAt = ts; }, root, { bubble: true });
  return id;
};
const left = () => listSessions({}, root).map((meta) => meta.id).sort();

test('a program\'s one call goes after its days; everything a person can have touched stays', () => {
  chat(programChat, 31, 'Read the folder');
  const kept = [
    chat(programChat, 29, 'Read the folder'), // still in its days
    chat(programChat, 40, 'Read the folder', '그래서 뭐가 문제야?'), // somebody went on
    chat({ ...programChat, projectId: 'garden' }, 40, 'Read the folder'),
    chat({ begunBy: 'program' }, 40, 'a question somebody piped'),
    chat({}, 40, '제주 여행'), chat({ source: 'tui', begunBy: 'seat' }, 40, '오늘 할 일'), chat({ source: 'pwa', origin: 'pwa' }, 40, '저녁 메뉴'),
  ];
  const parent = chat(programChat, 40, 'Read the folder'), child = createSession({ forkedFromId: parent }, root).id;
  expect(endProgramChats(null, now, root)).toBe(1);
  expect(left()).toEqual([...kept, parent, child].sort());
});

test('a finished one call leaves no chat, and never takes a person\'s chat with it', () => {
  const call = chat(programChat, 0, 'Say ok'), own = chat({}, 0, '안녕');
  expect(endProgramChats(call, now, root)).toBe(1);
  expect(endProgramChats(own, now, root)).toBe(0);
  expect(left()).toEqual([own]);
});

test('at most fifty go at once, and what a one call starts is not one call', () => {
  for (let i = 0; i < 53; i++) chat(programChat, 31, 'x');
  expect([endProgramChats(null, now, root), endProgramChats(null, now, root)]).toEqual([50, 3]);
  const env = { [ONE_CALL_ENV]: '1' };
  expect([takeOneCall(env), takeOneCall(env)]).toEqual([true, false]);
});

// Each is the only thing a person did with the chat; what it did is then taken back where it can be, so that only the ended mark keeps it.
const signs: readonly (readonly [string, (id: string) => unknown])[] = [
  ['a name, given on the page', async (id) => {
    const was = process.env.ELANOUS_SESSION_ROOT; process.env.ELANOUS_SESSION_ROOT = root;
    try { expect((await handleSessionsStorePatch(new Request('http://t/v1/sessions/store/x', { method: 'PATCH', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ title: '봄 화단' }) }), id, { bearerToken: 't' })).status).toBe(200); }
    finally { if (was === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = was; }
  }],
  ['a project, also when it is taken out again', (id) => {
    const was = process.env.ELANOUS_SESSION_ROOT; process.env.ELANOUS_SESSION_ROOT = root;
    try { expect(bindSessionProject(id, 'garden')).toBe(true); } finally { if (was === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = was; }
    updateSessionMeta(id, (meta) => { delete meta.projectId; }, root);
  }],
  ['a second line, also when the record is made shorter later', (id) => {
    appendMessage(id, { role: 'user', content: '그래서 뭐가 문제야?', ts: new Date(now - 40 * DAY).toISOString() }, root);
    rewriteSessionMessages(id, [{ role: 'assistant', content: 'a summary', ts: new Date(now).toISOString() }], root);
  }],
  ['another chat made from it, also when that one is deleted', (id) => { deleteSession(forkSessionById(id, {}, root)!.meta.id, root); }],
  ['a Telegram chat', (id) => attachTelegramBinding(id, 1, undefined, root)],
  ['a Discord channel', (id) => attachDiscordBinding(id, 'c', undefined, root)],
  ['the terminal it was opened in', (id) => setCliBinding(id, true, root)],
  ['a screen it was opened on', (id) => subscribeSession(id, { surface: 'acp', endpoint: 'page' }, {}, root)],
];
for (const [what, sign] of signs) test(`one sign of a person ends the days for good: ${what}`, async () => {
  const touched = chat(programChat, 31, 'Read the folder'); chat(programChat, 31, 'Read the folder');
  await sign(touched);
  expect(listSessions({}, root).find((meta) => meta.id === touched)?.keptDays).toBeUndefined();
  expect(endProgramChats(null, now + 400 * DAY, root)).toBe(1); // the untouched one beside it goes
  expect(endProgramChats(touched, now, root)).toBe(0); // not even as the finished call
  expect(left()).toEqual([touched]);
});

test('the call\'s own writing is no sign of a person: its answer, what its tools gave back', () => {
  const id = chat(programChat, 40, 'Read the folder');
  appendMessage(id, { role: 'user', content: '[tool_result] a list', ts: new Date(now - 40 * DAY).toISOString() }, root);
  appendMessage(id, { role: 'assistant', content: 'done', ts: new Date(now - 40 * DAY).toISOString() }, root);
  expect(endProgramChats(null, now, root)).toBe(1);
});
