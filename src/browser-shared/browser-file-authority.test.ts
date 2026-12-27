import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { conversationAttachment, rememberConversationAttachments } from './browser-file-authority.js';
import { defaultSessionStore } from '../session/session-store.js';
import { saveAttachmentBlob } from '../boot/attachment-store.js';

const roots: string[] = [];
let previousRoot: string | undefined;
beforeEach(() => {
  previousRoot = process.env.ELANOUS_SESSION_ROOT;
  const root = mkdtempSync(join(tmpdir(), 'attachment-sessions-'));
  roots.push(root);
  process.env.ELANOUS_SESSION_ROOT = root;
});
afterEach(() => {
  if (previousRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
  else process.env.ELANOUS_SESSION_ROOT = previousRoot;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('an attached file cannot be changed in place even if its size and modification time are restored', () => {
  const root = mkdtempSync(join(tmpdir(), 'attachment-authority-'));
  roots.push(root);
  const path = join(root, 'table.csv');
  writeFileSync(path, 'a,1\n');
  const time = new Date('2020-01-01T00:00:00.000Z');
  utimesSync(path, time, time);
  const session = randomUUID();
  rememberConversationAttachments(session, [{ type: 'resource_link', uri: pathToFileURL(path).href }]);
  expect(conversationAttachment(session, path)).not.toBeNull();
  expect(conversationAttachment(randomUUID(), path)).toBeNull();
  const before = statSync(path);
  writeFileSync(path, 'b,2\n');
  utimesSync(path, time, time);
  const after = statSync(path);
  expect([after.size, after.mtimeMs, after.dev, after.ino]).toEqual([before.size, before.mtimeMs, before.dev, before.ino]);
  expect(conversationAttachment(session, path)).toBeNull();
});

test('restart restores only an untampered attachment for its own conversation', () => {
  const root = mkdtempSync(join(tmpdir(), 'attachment-restart-'));
  roots.push(root);
  const path = join(root, 'table.csv');
  writeFileSync(path, 'name,value\napple,7\n');
  const session = randomUUID();
  const other = randomUUID();
  const previous = process.env.ELANOUS_SESSION_ROOT;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  const lookup = (id: string) => {
    const child = Bun.spawnSync([process.execPath, '-e', `import { conversationAttachment } from './src/browser-shared/browser-file-authority.ts'; console.log(JSON.stringify(conversationAttachment(process.env.TEST_SESSION!, process.env.TEST_FILE!)))`], {
      env: { ...process.env, TEST_SESSION: id, TEST_FILE: path }, stdout: 'pipe', stderr: 'pipe',
    });
    expect(child.exitCode).toBe(0);
    return JSON.parse(child.stdout.toString());
  };
  try {
    rememberConversationAttachments(session, [{ type: 'resource_link', uri: pathToFileURL(path).href }]);
    expect(lookup(session)?.path).toBe(path);
    defaultSessionStore.appendById(other, { role: 'user', content: `[attached] ${path}`, ts: new Date().toISOString() });
    defaultSessionStore.appendById(other, { role: 'assistant', content: `Read ${path}`, ts: new Date().toISOString() });
    expect(lookup(other)).toBeNull();
    const history = join(root, 'sessions', `${session}.jsonl`);
    const line = JSON.parse(readFileSync(history, 'utf8').trim());
    line.attachmentAuthority.file.contentHash = '0'.repeat(64);
    writeFileSync(history, JSON.stringify(line) + '\n');
    expect(lookup(session)).toBeNull();
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SESSION_ROOT;
    else process.env.ELANOUS_SESSION_ROOT = previous;
  }
});

test('a path in user or assistant text is not an attachment', () => {
  const root = mkdtempSync(join(tmpdir(), 'attachment-text-'));
  roots.push(root);
  const path = join(root, 'table.csv');
  writeFileSync(path, 'a,1\n');
  const session = randomUUID();
  rememberConversationAttachments(session, [{ type: 'text', uri: pathToFileURL(path).href }]);
  expect(conversationAttachment(session, path)).toBeNull();
});

test('a restarted service reads the original attached table, but not a replacement', async () => {
  const saved = await saveAttachmentBlob({ blob: new Blob(['name,value\napple,7\n']), filename: 'table.csv' });
  expect(saved.ok).toBe(true);
  if (!saved.ok) throw new Error(saved.detail);
  const path = saved.entry.path;
  const session = randomUUID();
  const read = (id: string) => Bun.spawnSync([process.execPath, '-e', `
    import { dispatchRead } from './src/boot/daemon-tools/read.ts';
    try {
      const result = await dispatchRead({ file_path: process.env.TEST_FILE! }, { cwd: process.env.TEST_CWD!, sessionId: process.env.TEST_SESSION! });
      console.log(JSON.stringify(result.content));
    } catch { console.log('null'); }
  `], { env: { ...process.env, TEST_SESSION: id, TEST_FILE: path, TEST_CWD: process.env.ELANOUS_SESSION_ROOT! }, stdout: 'pipe', stderr: 'pipe' });
  try {
    rememberConversationAttachments(session, [{ type: 'resource_link', uri: pathToFileURL(path).href }]);
    const original = read(session);
    expect(original.exitCode).toBe(0);
    expect(JSON.parse(original.stdout.toString())).toBe('name,value\napple,7\n');
    const other = read(randomUUID());
    expect(other.exitCode).toBe(0);
    expect(JSON.parse(other.stdout.toString())).toBeNull();
    const replacement = `${path}.new`;
    writeFileSync(replacement, 'name,value\napple,7\n');
    renameSync(replacement, path);
    const replaced = read(session);
    expect(replaced.exitCode).toBe(0);
    expect(JSON.parse(replaced.stdout.toString())).toBeNull();
  } finally {
    rmSync(join(path, '..'), { recursive: true, force: true });
  }
});
