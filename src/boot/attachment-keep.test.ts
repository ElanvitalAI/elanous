// SHARED-FILES-OUTLIVE-A-RESTART — a restart is the first shelf being empty. Real files, the real conversation store and the real room ledger.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveAttachmentBlob, resolveAttachmentPath, tmpAttachmentDir } from './attachment-store.js';
import { handedOn, keepAttachments, keptShelf, noteTaken, releaseAttachments, sweepAttachments } from './attachment-keep.js';
import { appendMessage, createSession, deleteSession, forkSessionById } from '../session/index.js';
import { createRoomLedger, type RoomPrincipal } from '../rooms/room-ledger.js';
import { readRoomsPolicy } from '../rooms/room-policy.js';
import { handleAttachmentGet, handleAttachmentUpload } from '../nexus/api/meta-api.js';

let dir: string, id: string, path: string, kept: string | undefined;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'keep-')); kept = process.env.ELANOUS_SESSION_ROOT; process.env.ELANOUS_SESSION_ROOT = join(dir, 'sessions');
  const saved = await saveAttachmentBlob({ blob: new Blob(['name,cups\nmin,3\n'], { type: 'text/csv' }), filename: '예약 표.csv', baseDir: tmpAttachmentDir() }); // as uploads lay before the store left /tmp: a restart takes them
  if (!saved.ok) throw new Error(saved.reason);
  ({ id, path } = saved.entry);
});
afterEach(() => { if (kept === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = kept; rmSync(dir, { recursive: true, force: true }); rmSync(join(tmpAttachmentDir(), id), { recursive: true, force: true }); });
const restart = () => rmSync(join(tmpAttachmentDir(), id), { recursive: true, force: true });
const shelf = () => join(dir, 'attachments');
const get = async () => { const res = await handleAttachmentGet(new Request(`http://127.0.0.1/v1/attachments/${id}`, { headers: { authorization: 'Bearer synthetic' } }), id, { bearerToken: 'synthetic' } as never); return res.status === 200 ? await res.text() : res.status; };
const say = (session: string) => appendMessage(session, { role: 'user', content: `look\n[attached] ${path}`, ts: '2026-12-28T00:00:00.000Z' });

test('a file of a saved chat is still given after a restart, and goes with the last chat that has it', async () => {
  const chat = createSession({ source: 'pwa' } as never).id;
  say(chat);
  restart();
  expect(await get()).toBe('name,cups\nmin,3\n');
  const fork = forkSessionById(chat)!.meta.id;
  deleteSession(chat);
  expect(await get()).toBe('name,cups\nmin,3\n');
  deleteSession(fork);
  expect(await get()).toBe(404);
  expect(existsSync(join(shelf(), id))).toBe(false);
});

test('a file nobody sent is not kept', async () => { restart(); expect(await get()).toBe(404); });

test('a file shared into a room stays until its line is deleted', () => {
  const alice = { kind: 'human', address: 'human:alice', spaces: ['org:acme'] } as Extract<RoomPrincipal, { kind: 'human' }>;
  const ledger = createRoomLedger({ dir: join(dir, 'rooms'), policy: readRoomsPolicy(), shelf: keptShelf(join(dir, 'sessions')) });
  const room = ledger.createRoom(alice, { space: 'org:acme', title: 'Team' });
  if (!room.ok) throw new Error(room.message);
  const said = ledger.post(alice, room.value.id, { body: '', shared: [{ kind: 'file', title: 'table', file: { id, name: '예약 표.csv', type: 'text/csv', size: 16 } }] });
  if (!said.ok) throw new Error(said.message);
  restart();
  expect(readFileSync(resolveAttachmentPath(id, shelf())!, 'utf8')).toBe('name,cups\nmin,3\n');
  expect(ledger.remove(alice, room.value.id, said.value.message.id).ok).toBe(true);
  expect(resolveAttachmentPath(id, shelf())).toBeNull();
});

test('words that only look like an id keep nothing, and a made-up owner cannot leave the shelf', () => {
  keepAttachments(shelf(), 'chat:x', 'att-zzzz-0000 ../../att-aaaa-1111');
  expect(existsSync(shelf())).toBe(false);
  keepAttachments(shelf(), 'chat:../../up', id);
  expect(existsSync(join(shelf(), '.refs', id, 'chat%3A%2E%2E%2F%2E%2E%2Fup'))).toBe(true);
});

test('deleting a chat takes its first upload along, only when no other chat has the file', async () => {
  const [one, two] = [createSession({ source: 'pwa' } as never).id, createSession({ source: 'pwa' } as never).id];
  noteTaken(shelf(), id);
  say(one); say(two);
  deleteSession(one);
  expect(readFileSync(path, 'utf8')).toBe('name,cups\nmin,3\n');
  deleteSession(two);
  expect(existsSync(join(tmpAttachmentDir(), id))).toBe(false);
});

const old = (file: string) => { const then = new Date(Date.now() - 31 * 24 * 3600_000); utimesSync(file, then, then); };
const put = (store: string, name: string, files: readonly string[], aged = true) => { const folder = join(store, name); mkdirSync(folder, { recursive: true }); for (const file of files) { writeFileSync(join(folder, file), name); if (aged) old(join(folder, file)); } if (aged) old(folder); return folder; };

test('only the one file goes with the chat: what somebody else put beside it stays, a link is not followed', () => {
  noteTaken(shelf(), 'att-aaaaaaaa-0001'); noteTaken(shelf(), 'att-aaaaaaaa-0002');
  const store = join(dir, 'store'), beside = put(store, 'att-aaaaaaaa-0001', ['mine.txt', 'other.txt'], false);
  keepAttachments(shelf(), 'chat:a', 'att-aaaaaaaa-0001', store);
  const kept = readdirSync(join(shelf(), 'att-aaaaaaaa-0001'))[0]!;
  releaseAttachments(shelf(), ['chat:a'], store);
  expect(readdirSync(beside)).toEqual(['mine.txt', 'other.txt'].filter((name) => name !== kept));
  const theirs = put(join(dir, 'elsewhere'), 'x', ['mine.txt'], false);
  symlinkSync(theirs, join(store, 'att-aaaaaaaa-0002'));
  mkdirSync(join(shelf(), '.refs', 'att-aaaaaaaa-0002'), { recursive: true }); writeFileSync(join(shelf(), '.refs', 'att-aaaaaaaa-0002', 'chat%3Aa'), '');
  mkdirSync(join(shelf(), 'att-aaaaaaaa-0002')); writeFileSync(join(shelf(), 'att-aaaaaaaa-0002', 'mine.txt'), '');
  releaseAttachments(shelf(), ['chat:a'], store);
  expect(existsSync(join(theirs, 'mine.txt'))).toBe(true);
});

test('the 30-day sweep takes only old uploads this service took in and nobody uses', () => {
  const store = join(dir, 'store');
  put(store, 'att-aaaaaaaa-0001', ['old.txt', 'made.png']); put(store, 'att-aaaaaaaa-0002', ['used.txt']); put(store, 'att-aaaaaaaa-0003', ['new.txt'], false);
  put(store, 'other-program', ['theirs.txt']); put(store, 'terminal', ['theirs.txt']);
  mkdirSync(join(put(store, 'att-aaaaaaaa-0004', ['a.txt']), 'deep')); old(join(store, 'att-aaaaaaaa-0004'));
  put(join(dir, 'elsewhere'), 'x', ['mine.txt']); symlinkSync(join(dir, 'elsewhere', 'x'), join(store, 'att-aaaaaaaa-0005'));
  for (const n of [1, 2, 3, 4, 5]) noteTaken(shelf(), `att-aaaaaaaa-000${n}`);
  noteTaken(shelf(), 'other-program'); noteTaken(shelf(), '../up');
  keepAttachments(shelf(), 'chat:a', 'att-aaaaaaaa-0002', store);
  expect(sweepAttachments(shelf(), store)).toBe(1);
  expect(readdirSync(store).sort()).toEqual(['att-aaaaaaaa-0002', 'att-aaaaaaaa-0003', 'att-aaaaaaaa-0004', 'att-aaaaaaaa-0005', 'other-program', 'terminal']);
  expect(existsSync(join(dir, 'elsewhere', 'x', 'mine.txt'))).toBe(true);
  symlinkSync(store, join(dir, 'linked')); releaseAttachments(shelf(), ['chat:a'], join(dir, 'none'));
  expect(sweepAttachments(shelf(), join(dir, 'linked'))).toBe(0);
});

test('what this service did not take in, or what went on to somebody else, is never removed', () => {
  const store = join(dir, 'store'), second = join(dir, 'second', 'attachments');
  for (const n of [1, 2, 3]) put(store, `att-aaaaaaaa-000${n}`, ['a.png']);
  noteTaken(second, 'att-aaaaaaaa-0002'); // the upload of a second profile, whose chat this one cannot see
  noteTaken(shelf(), 'att-aaaaaaaa-0003'); handedOn(shelf(), 'att-aaaaaaaa-0003');
  expect(sweepAttachments(shelf(), store)).toBe(0);
  keepAttachments(shelf(), 'chat:a', 'att-aaaaaaaa-0001 att-aaaaaaaa-0002', store);
  releaseAttachments(shelf(), ['chat:a'], store);
  expect(readdirSync(store).sort()).toEqual(['att-aaaaaaaa-0001', 'att-aaaaaaaa-0002', 'att-aaaaaaaa-0003']);
});

test('a chat whose mark could not be written keeps its first upload', () => {
  const store = join(dir, 'store'); put(store, 'att-aaaaaaaa-0001', ['a.png']); noteTaken(shelf(), 'att-aaaaaaaa-0001');
  writeFileSync(join(shelf(), '.refs'), ''); // no folder for marks can be made here
  keepAttachments(shelf(), 'chat:a', 'att-aaaaaaaa-0001', store); rmSync(join(shelf(), '.refs'));
  expect(sweepAttachments(shelf(), store)).toBe(0);
  expect(readdirSync(store)).toEqual(['att-aaaaaaaa-0001']);
});

test('an upload through the door is written down; one for a terminal is not', async () => {
  const upload = async (from?: string) => { const form = new FormData(); form.set('file', new File(['x'], 'a.txt', { type: 'text/plain' })); if (from) form.set('from', from);
    const res = await handleAttachmentUpload(new Request('http://127.0.0.1/v1/attachments', { method: 'POST', headers: { authorization: 'Bearer synthetic' }, body: form }), { bearerToken: 'synthetic' } as never);
    expect(res.status).toBe(201); return await res.json() as { id: string; path: string }; };
  const [one, two] = [await upload(), await upload('terminal')];
  try { expect(readdirSync(join(shelf(), '.taken'))).toEqual([one.id]); } finally { for (const { path } of [one, two]) rmSync(join(path, '..'), { recursive: true, force: true }); }
});
