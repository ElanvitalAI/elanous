// CHAT-FILE-OPENS — a chat's own files open; every other place of the disk stays shut.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepAttachments, noteMade, releaseAttachments } from '../../boot/attachment-keep.js';
import { CHAT_FILE_PATH, handleChatFile } from './chat-file-route.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'chat-file-'))), store = join(root, 'store'), shelf = join(root, 'shelf');
afterAll(() => rmSync(root, { recursive: true, force: true }));
const mine = 'att-mine0001-aaaa', other = 'att-other001-bbbb';
for (const id of [mine, other]) { mkdirSync(join(store, id, 'deep'), { recursive: true }); writeFileSync(join(store, id, 'photo.png'), id); }
keepAttachments(shelf, 'chat:one', `[attached] ${join(store, mine, 'photo.png')}`, store);
keepAttachments(shelf, 'chat:two', `[attached] ${join(store, other, 'photo.png')}`, store);
writeFileSync(join(store, mine, '사진 400.png'), 'made'); writeFileSync(join(store, mine, 'page.html'), '<script>1</script>'); writeFileSync(join(store, mine, 'deep', 'x.png'), 'deep');
writeFileSync(join(root, 'secret.png'), 'secret'); symlinkSync(join(root, 'secret.png'), join(store, mine, 'link.png'));
const get = (session: string, path: string, method = 'GET') => handleChatFile(new Request(`http://127.0.0.1${CHAT_FILE_PATH}?${new URLSearchParams({ session, path })}`, { method }), { store, shelf });

test('what was handed over in this chat, and what the AI put beside it, is given', async () => {
  expect(await (await get('one', join(store, mine, 'photo.png'))).text()).toBe(mine);
  const made = await get('one', join(store, mine, '사진 400.png'));
  expect([made.status, made.headers.get('content-type'), await made.text()]).toEqual([200, 'image/png', 'made']);
  const page = await get('one', join(store, mine, 'page.html'));
  expect([page.headers.get('content-type'), page.headers.get('content-security-policy')]).toEqual(['application/octet-stream', 'sandbox']);
});
test('another chat, another place, a deeper folder, a walk with .. and a link are refused', async () => {
  expect((await get('one', join(store, other, 'photo.png'))).status).toBe(403);
  expect((await get('', join(store, mine, 'photo.png'))).status).toBe(403);
  for (const path of [join(root, 'secret.png'), '/etc/hosts', join(store, mine, 'deep', 'x.png'), `${store}/${mine}/../../secret.png`, 'photo.png', '']) expect((await get('one', path)).status).toBe(403);
  expect((await get('one', join(store, mine, 'link.png'))).status).toBe(404);
  expect((await get('one', join(store, mine, 'gone.png'))).status).toBe(404);
  expect((await get('one', join(store, mine, 'photo.png'), 'POST')).status).toBe(405);
});
test('after a restart the file handed over is still given', async () => {
  rmSync(join(store, mine), { recursive: true });
  expect(await (await get('one', join(store, mine, 'photo.png'))).text()).toBe(mine);
  expect((await get('one', join(store, mine, '사진 400.png'))).status).toBe(404);
});

test('as a made picture only what our tool made in this very chat opens, whatever a tool\'s answer names', async () => {
  const made = 'att-made0001-cccc', place = join(store, made, 'cup-new.png');
  mkdirSync(join(store, made), { recursive: true }); writeFileSync(place, 'made');
  keepAttachments(shelf, 'chat:one', place, store); noteMade(shelf, 'chat:one', place);
  writeFileSync(join(store, made, 'note.txt'), 'note');
  // A line of chat «one» names the picture of chat «two»: that alone opens it as a file of the talk, never as a made picture.
  keepAttachments(shelf, 'chat:one', `see ${join(store, other, 'photo.png')}`, store);
  const ask = (session: string, path: string, part = 'screen') => handleChatFile(new Request(`http://127.0.0.1${CHAT_FILE_PATH}?${new URLSearchParams({ session, path, made: part })}`), { store, shelf });
  expect(await (await ask('one', place)).text()).toBe('made');
  expect([await (await ask('one', place, '0')).text(), await (await ask('one', place, '1')).text()]).toEqual(['made', '']);
  for (const path of [join(store, other, 'photo.png'), join(store, made, 'note.txt'), `${store}/${made}/../${other}/photo.png`, `${store}/${made}/../${made}/cup-new.png`, `${store}/${made}/../../secret.png`, join(root, 'secret.png'), '/etc/hosts']) {
    for (const part of ['screen', '0']) expect((await ask('one', path, part)).status).toBe(403);
  }
  expect((await ask('two', place)).status).toBe(403);
  expect((await ask('one', place, '-1')).status).toBe(403);
  rmSync(place); rmSync(join(shelf, made, 'cup-new.png')); symlinkSync(join(root, 'secret.png'), place); // the file is changed for a link that leads out
  expect((await ask('one', place)).status).toBe(404);
  releaseAttachments(shelf, ['chat:one'], store);
  expect(existsSync(join(shelf, '.made', made))).toBe(false);
});
