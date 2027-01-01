import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendMessage, createSession, deleteSession, findMissingChats, listSessions, restoreMissingChats, sessionFile } from './index.js';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'chat-missing-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const chat = (text: string, extra = {}) => {
  const { id } = createSession({}, root);
  appendMessage(id, { role: 'user', content: text, ts: new Date().toISOString(), ...extra }, root);
  appendMessage(id, { role: 'assistant', content: 'ok', ts: new Date().toISOString() }, root);
  return id;
};

test('findMissingChats counts omitted person chats without modifying index.json, and restoreMissingChats is idempotent', () => {
  const keep = chat('Keep me');
  const lost1 = chat('Lost one');
  const lost2 = chat('Lost two');
  const prog = chat('You are the verifier. Read the folder.');
  const auto = chat('[scheduled] Morning report', { from: { kind: 'system', origin: 'scheduled' } });
  const gone = chat('Deleted chat');
  deleteSession(gone, root);

  const keptOnly = listSessions({}, root).filter((m) => m.id === keep);
  writeFileSync(join(root, 'index.json'), JSON.stringify(keptOnly, null, 2));
  rmSync(join(root, 'index.kept.json'), { force: true });
  const indexBefore = readFileSync(join(root, 'index.json'), 'utf8');

  const found = findMissingChats(root);
  expect(found.ok).toBe(true);
  if (found.ok) expect(found.ids.slice().sort()).toEqual([lost1, lost2].sort());
  expect(readFileSync(join(root, 'index.json'), 'utf8')).toBe(indexBefore);

  const firstRestore = restoreMissingChats(root);
  expect(firstRestore.ok).toBe(true);
  if (firstRestore.ok) expect(firstRestore.restored).toBe(2);
  expect(listSessions({}, root).map((m) => m.id).sort()).toEqual([keep, lost1, lost2].sort());
  expect(listSessions({}, root).some((m) => m.id === prog || m.id === auto || m.id === gone)).toBe(false);

  const secondRestore = restoreMissingChats(root);
  expect(secondRestore).toEqual({ ok: true, restored: 0, count: 0, ids: [] });
});

test('one broken .jsonl directory or zero-only file does not block other missing chats', () => {
  const keep = chat('Keep');
  const lost = chat('Recoverable');
  const keptOnly = listSessions({}, root).filter((m) => m.id === keep);
  writeFileSync(join(root, 'index.json'), JSON.stringify(keptOnly, null, 2));
  rmSync(join(root, 'index.kept.json'), { force: true });

  mkdirSync(join(root, 'not-a-file.jsonl'));
  writeFileSync(sessionFile('zeros-only', root), Buffer.alloc(64));

  const found = findMissingChats(root);
  expect(found).toEqual({ ok: true, count: 1, ids: [lost] });
});

test('unreadable index.json returns error instead of 0', () => {
  writeFileSync(join(root, 'index.json'), '{broken');
  expect(findMissingChats(root)).toEqual({ ok: false, error: 'unreadable' });
  expect(restoreMissingChats(root)).toEqual({ ok: false, error: 'unreadable' });
});
