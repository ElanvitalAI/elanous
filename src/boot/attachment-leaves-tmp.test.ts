// ATTACHMENTS-LEAVE-TMP — new uploads lie in the state folder; what lay in /tmp before is read there and not moved; and the closed
// place, which keeps the state folder shut, opens the files of the chat at hand and nothing beside them.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { closedPlaceArgv, closedPlaceAvailable, keptPlace } from '../shell-primitive/closed-place.js';
import { tmpdir } from 'node:os';
import { filesOf, keepAttachments, keptShelf, releaseAttachments, handedOn } from './attachment-keep.js';
import { attachedFilePath, defaultAttachmentBaseDir, resolveAttachmentPath, saveAttachmentBlob, tmpAttachmentDir } from './attachment-store.js';

const made: string[] = [];
let state: string | undefined;
const before = process.env.ELANOUS_SESSION_ROOT;
function ownState(): string {
  state = realpathSync(mkdtempSync(join(tmpdir(), 'leaves-tmp-')));
  process.env.ELANOUS_SESSION_ROOT = join(state, '.elanous', 'sessions');
  return join(state, '.elanous');
}
afterEach(() => {
  if (before === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = before;
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
  if (state) rmSync(state, { recursive: true, force: true });
});
const upload = async (name: string) => {
  const saved = await saveAttachmentBlob({ blob: new Blob(['sales,3\n']), filename: name });
  if (!saved.ok) throw new Error(saved.reason);
  return saved.entry;
};

test('a new upload lies in the state folder, closed to others, and the shelf holds it once', async () => {
  const home = ownState(), entry = await upload('list.csv');
  expect(entry.path).toBe(join(home, 'attachments', entry.id, 'list.csv'));
  expect(keptShelf(process.env.ELANOUS_SESSION_ROOT!)).toBe(defaultAttachmentBaseDir());
  expect(existsSync(join(tmpAttachmentDir(), entry.id))).toBe(false);
  if (process.platform !== 'win32') {
    expect(statSync(entry.path).mode & 0o777).toBe(0o600);
    expect(statSync(defaultAttachmentBaseDir()).mode & 0o777).toBe(0o700);
  }
  keepAttachments(defaultAttachmentBaseDir(), 'chat:a', `[attached] ${entry.path}`);
  expect(resolveAttachmentPath(entry.id)).toBe(entry.path);
  releaseAttachments(defaultAttachmentBaseDir(), ['chat:a']);
  expect(existsSync(entry.path)).toBe(false);
});

test('a file that went on to a letter stays when its chat is deleted', async () => {
  ownState();
  const entry = await upload('letter.csv'), shelf = defaultAttachmentBaseDir();
  keepAttachments(shelf, 'chat:a', entry.id);
  handedOn(shelf, entry.id);
  releaseAttachments(shelf, ['chat:a']);
  expect(existsSync(entry.path)).toBe(true);
});

test('what was put in /tmp before is read where it is, and its kept copy serves once /tmp is emptied', () => {
  ownState();
  const id = `att-old${Date.now().toString(36)}-0001`, folder = join(tmpAttachmentDir(), id), file = join(folder, 'old.csv');
  made.push(folder);
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, 'old');
  expect(resolveAttachmentPath(id)).toBe(file);
  expect(attachedFilePath(file)).toBe(realpathSync(file));
  keepAttachments(defaultAttachmentBaseDir(), 'chat:a', `[attached] ${file}`);
  expect(existsSync(file)).toBe(true); // copied, not moved
  rmSync(folder, { recursive: true, force: true });
  expect(resolveAttachmentPath(id)).toBe(join(defaultAttachmentBaseDir(), id, 'old.csv'));
});

test('the closed place opens the files of this chat by name: no other chat\'s, no link, no key', async () => {
  const home = ownState(), shelf = defaultAttachmentBaseDir();
  const mine = await upload('list.csv'), theirs = await upload('other.csv'), key = await upload('server.pem');
  keepAttachments(shelf, 'chat:b', theirs.id);
  keepAttachments(shelf, 'chat:a', `${mine.id} ${theirs.id} ${key.id} att-zzzz-0000`); // naming another chat's file does not make it one's own
  const link = join(dirname(mine.path), 'link.csv');
  symlinkSync(theirs.path, link);
  writeFileSync(join(home, 'auth.json'), 'synthetic');
  const open = filesOf(shelf, 'chat:a');
  expect([...new Set(open)].sort()).toEqual([key.path, mine.path].sort());
  expect(keptPlace(mine.path, undefined, undefined, open)).toBe(false);
  const shut = [theirs.path, link, key.path, join(home, 'auth.json'), shelf];
  for (const path of shut) expect([path, keptPlace(path, undefined, undefined, open)]).toEqual([path, true]);
  if (!closedPlaceAvailable()) return;
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'leaves-tmp-closed-')));
  made.push(tmp);
  const run = (command: string) => Bun.spawnSync(closedPlaceArgv(['/bin/sh', '-c', command], tmp, [], open)).exitCode;
  expect(run(`cat '${mine.path}'`)).toBe(0);
  for (const path of shut.slice(0, -1)) expect([path, run(`cat '${path}'`)]).not.toEqual([path, 0]);
  expect(run(`ls '${shelf}'`)).not.toBe(0);
  expect(run(`echo more >> '${mine.path}'`)).not.toBe(0);
});
