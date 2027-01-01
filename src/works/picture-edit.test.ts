// CHAT-EDITS-A-PICTURE — what the scene does not show: a large photo, a maker that fails, two calls at once, and «Stop».
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import policy from '../../graphs/policies/chat-picture-edit.yaml';
import { keepAttachments } from '../boot/attachment-keep.js';
import type { ImageResult } from '../kit/atelier-image/contract.js';
import { CHAT_FILE_PATH, handleChatFile } from '../nexus/api/chat-file-route.js';
import { PICTURE_PART_BYTES } from './made-picture.js';
import { dispatchPictureEdit } from './picture-edit.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'picture-edit-'))), store = join(root, 'store'), shelf = join(root, 'shelf');
afterAll(() => rmSync(root, { recursive: true, force: true }));
const noise = async (width: number, height: number): Promise<Buffer> => {
  const raw = Buffer.alloc(width * height * 3); let at = 7; for (let i = 0; i < raw.length; i++) { at = (at * 1103515245 + 12345) & 0x7fffffff; raw[i] = at >> 16; }
  return sharp(raw, { raw: { width, height, channels: 3 } }).blur(1).jpeg({ quality: 95 }).toBuffer();
};
const given = await noise(300, 200);
function chat(name: string): { chat: string; store: string; shelf: string; signal: AbortSignal } {
  const folder = join(store, `att-${name}-0001`); mkdirSync(folder, { recursive: true }); mkdirSync(shelf, { recursive: true });
  writeFileSync(join(folder, 'cup.jpg'), given); keepAttachments(shelf, `chat:${name}`, `[attached] ${join(folder, 'cup.jpg')}`, store);
  return { chat: name, store, shelf, signal: new AbortController().signal };
}
const wish = { wish: 'blue', seller_mark: false }, ready = (bytes: Buffer): ImageResult => ({ status: 'ready', image: { bytes, mime: 'image/jpeg' } });

test('a large photo is kept whole and comes whole in parts, the chat shows a copy that fits the relay; a maker that fails is followed by the next', async () => {
  const large = await noise(2400, 1600), asked: string[] = [];
  const got = await dispatchPictureEdit(wish, { ...chat('large'), makers: { codex: async () => { asked.push('codex'); return { status: 'failed' }; }, google: async () => { asked.push('google'); return ready(large); } } });
  if (!('picture' in got)) throw new Error(got.error);
  expect(asked).toEqual(['codex', 'google']);
  expect(got.picture).toMatchObject({ by: 'Google', width: 2400, height: 1600 });
  expect(large.length).toBeGreaterThan(PICTURE_PART_BYTES);
  expect(readFileSync(got.picture.place).equals(large)).toBe(true);
  const ask = (made: string) => handleChatFile(new Request(`http://127.0.0.1${CHAT_FILE_PATH}?${new URLSearchParams({ session: 'large', path: got.picture.place, made })}`), { store, shelf });
  const shown = await ask('screen'), copy = Buffer.from(await shown.arrayBuffer());
  expect(shown.headers.get('content-type')).toBe('image/webp');
  expect(copy.length <= policy.screen_max_kb * 1024).toBe(true);
  const parts: Buffer[] = [];
  do parts.push(Buffer.from(await (await ask(String(parts.length))).arrayBuffer())); while (parts.at(-1)!.length === PICTURE_PART_BYTES);
  expect(Buffer.concat(parts).equals(large)).toBe(true);
});

test('half a picture, or the same one again, is no answer', async () => {
  const half = await noise(400, 300);
  expect(await dispatchPictureEdit(wish, { ...chat('half'), makers: { codex: async () => ready(half.subarray(0, half.length / 2)), google: async (image) => ({ status: 'ready', image }) } })).toMatchObject({ code: 'no-answer' });
});

test('two calls for one wish use the account once, and «Stop» ends it', async () => {
  const deps = chat('twice'), stop = new AbortController(); let asked = 0;
  const makers = { codex: (_image: unknown, _wish: string, signal: AbortSignal) => { asked++; return new Promise<ImageResult>((done) => signal.addEventListener('abort', () => done({ status: 'failed' }))); } };
  const first = dispatchPictureEdit(wish, { ...deps, signal: stop.signal, makers });
  expect(await dispatchPictureEdit(wish, { ...deps, makers })).toMatchObject({ code: 'busy' });
  while (!asked) await new Promise((done) => setTimeout(done, 5)); // wait-reason: the picture is read before the maker is asked
  stop.abort();
  expect(await first).toMatchObject({ code: 'cancelled' });
  expect(asked).toBe(1);
});
