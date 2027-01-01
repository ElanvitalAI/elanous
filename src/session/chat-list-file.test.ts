// CHAT-LIST-SURVIVES-A-POWER-CUT — made-up chats, the real functions; what a power cut leaves is written by hand.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adoptSession, appendMessage, createSession, deleteSession, listSessions, loadSession, loadSessionIncremental, sessionFile, updateSessionMeta } from './index.js';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'chat-list-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const list = () => join(root, 'index.json');
const kept = () => join(root, 'index.kept.json');
/** Under a new name, as the writer does: the last flushed list is a second name of the old file. */
const leave = (path: string, bytes: Buffer | string): void => { writeFileSync(`${path}.x`, bytes); renameSync(`${path}.x`, path); };
const say = (id: string, role: 'user' | 'assistant' | 'tool', content: string) => appendMessage(id, { role, content, ts: new Date().toISOString() }, root);
const chat = (words: string, opts = {}) => { const id = createSession(opts, root).id; say(id, 'user', words); say(id, 'assistant', `answer to ${words}`); return id; };
const titles = () => listSessions({}, root).map((m) => m.title).sort();
const aside = () => readdirSync(root).filter((name) => name.startsWith('index.unreadable-'));

const cuts: [string, () => void][] = [
  ['zeros', () => leave(list(), Buffer.alloc(readFileSync(list()).length))],
  ['half a file', () => leave(list(), readFileSync(list()).subarray(0, 200))],
  ['an empty file', () => leave(list(), '')],
  ['another thing than a list', () => leave(list(), '{}')],
  ['no file', () => unlinkSync(list())],
];
for (const [what, cut] of cuts) for (const without of [false, true]) {
  test(`${what}${without ? ', and no earlier list either' : ''}: every chat is there, also after a new one`, () => {
    chat('buy milk'); chat('사과 두 개 사기');
    cut();
    if (without) rmSync(kept());
    chat('third');
    expect(titles()).toEqual(['buy milk', 'third', '사과 두 개 사기'].sort());
    expect(listSessions({}, root).find((m) => m.title === 'buy milk')!.messageCount).toBe(2);
    expect(aside().length).toBe(what === 'no file' ? 0 : 1);
    expect(readdirSync(root).filter((name) => name.endsWith('.tmp') || name === '.index.lock')).toEqual([]);
  });
}

test('names, projects and owners come back from the last flushed list; a deleted chat does not', () => {
  const a = chat('first words', { projectId: 'p1', origin: 'pwa' }), gone = chat('secret');
  updateSessionMeta(a, (m) => { m.title = 'My own name'; }, root);
  deleteSession(gone, root);
  say(a, 'user', 'more');
  say(a, 'tool', 'not flushed'); // the list of this moment is lost, the one before it is not
  leave(list(), Buffer.alloc(400));
  const [only, ...rest] = listSessions({}, root);
  expect(rest).toEqual([]);
  expect(only).toMatchObject({ id: a, title: 'My own name', projectId: 'p1', origin: 'pwa', messageCount: 4 });
  expect(readFileSync(kept(), 'utf8')).not.toContain('secret');
});

test('a deleted chat stays away without any earlier list', () => {
  chat('stays'); deleteSession(chat('gone'), root);
  rmSync(kept()); leave(list(), '');
  expect(titles()).toEqual(['stays']);
});

test('a chat that holds only zeros: the others are listed, its file is not touched', () => {
  chat('fine');
  const lost = join(root, 'lost.jsonl');
  writeFileSync(lost, Buffer.alloc(260)); rmSync(kept()); leave(list(), Buffer.alloc(369));
  expect(titles()).toEqual(['fine']);
  expect(readFileSync(lost).length).toBe(260);
});

const line = (role: string, content: string, ts: string): string => JSON.stringify({ role, content, ts }) + '\n';
const long = 'x'.repeat(1024 * 1024), T1 = '2026-12-30T01:00:00.000Z', T2 = '2026-12-30T02:00:00.000Z';
const files: [string, string, object][] = [
  ['one line of 1 MB', line('user', `first words ${long}`, T1), { title: expect.stringContaining('first words'), createdAt: T1, updatedAt: T1, messageCount: 1 }],
  ['a long line at both ends', line('user', `paste ${long}`, T1) + line('assistant', long, T2), { title: expect.stringContaining('paste'), createdAt: T1, updatedAt: T2, messageCount: 2 }],
  ['long tool lines before the first own words', line('system', 'x', T1) + line('user', `late ${long}`, T2) + line('assistant', 'short', T2), { title: expect.stringContaining('late'), createdAt: T1, messageCount: 3 }],
  ['a last line that was cut', line('user', 'hello', T1) + line('assistant', long, T2).slice(0, 700_000), { title: 'hello', createdAt: T1, messageCount: 2 }],
  ['a line longer than what is read', line('user', 'y'.repeat(9 * 1024 * 1024), T1), { title: expect.stringMatching(/^y+/u), messageCount: 1 }],
  ['nothing that can be read', 'not a chat line', { title: '(new session)', messageCount: 0 }],
];
for (const [what, text, row] of files) test(`the list and the kept list are gone, and the chat is ${what}: it is listed`, () => {
  chat('fine');
  writeFileSync(join(root, 'long.jsonl'), text); rmSync(kept()); rmSync(list());
  const seen = listSessions({}, root).find((meta) => meta.id === 'long');
  expect(seen).toMatchObject({ ...row, ownerUnknown: true });
  expect(Number.isNaN(Date.parse(seen!.updatedAt))).toBe(false);
  expect(readFileSync(join(root, 'long.jsonl'), 'utf8') === text).toBe(true);
});

test('an empty chat file stays out', () => {
  chat('fine');
  writeFileSync(join(root, 'empty.jsonl'), ''); rmSync(kept()); rmSync(list());
  expect(titles()).toEqual(['fine']);
});

for (const [what, tail] of [['zeros', Buffer.alloc(120)], ['half a line', Buffer.from('{"role":"assistant","cont')]] as const) {
  test(`${what} at the end of a chat: what stood before is read, and the next line is not taken along`, () => {
    const id = chat('before');
    writeFileSync(sessionFile(id, root), Buffer.concat([readFileSync(sessionFile(id, root)), tail]));
    expect(loadSession(id, root)!.messages.map((m) => m.content)).toEqual(['before', 'answer to before']);
    say(id, 'user', 'after');
    for (const read of [loadSession, loadSessionIncremental]) expect(read(id, root)!.messages.map((m) => m.content)).toEqual(['before', 'answer to before', 'after']);
  });
}

test('a new computer has no chats, and looking writes nothing', () => {
  expect(listSessions({}, root)).toEqual([]);
  expect(readdirSync(root)).toEqual([]);
  expect(listSessions({}, join(root, 'not-there'))).toEqual([]);
  expect(existsSync(join(root, 'not-there'))).toBe(false);
});

test('a repaired list is repaired once', () => {
  chat('one'); leave(list(), ''); titles();
  const after = readFileSync(list(), 'utf8'); titles();
  expect(readFileSync(list(), 'utf8')).toBe(after);
  expect(aside().length).toBe(1);
});

test('a chat older than its place in the list keeps what the list said', () => {
  const id = chat('old'); adoptSession('empty-one', { title: 'Empty but named' }, root);
  utimesSync(sessionFile(id, root), new Date(0), new Date(0));
  leave(list(), Buffer.alloc(9));
  expect(titles()).toEqual(['Empty but named', 'old']);
});
