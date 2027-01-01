// PAGE-PICTURE-IS-WHOLE — the tool keeps only what opens as a picture; the page gets it whole, and says when it did not.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { acpApprovalGatedDispatch } from '../acp/core-turn-bridge.js';
import { INPUT_SOURCE_META_KEY } from '../acp/input-source-meta.js';
import { withPagePictures } from '../acp/page-pictures.js';
import type { AcpTurnContext } from '../acp/server.js';
import { rememberConversationAttachments } from '../browser-shared/browser-file-authority.js';
import { CHAT_FILE_PATH, handleChatFile } from '../nexus/api/chat-file-route.js';
import { dispatchPagePicture, pagePictureTool, pictureToAskAbout } from './chat-picture.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'page-picture-'))), store = join(root, 'store'), shelf = join(root, 'shelf');
const deps = { chat: 'one', store, shelf };
let photo: Buffer;
const sessions = process.env.ELANOUS_SESSION_ROOT;
const give = (chat: string, path: string): void => rememberConversationAttachments(chat, [{ type: 'image', uri: pathToFileURL(path).href }]);
beforeAll(async () => {
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  const noise = Buffer.alloc(2400 * 1800 * 3); for (let i = 0; i < noise.length; i++) noise[i] = (i * 7919) % 251;
  photo = await sharp(noise, { raw: { width: 2400, height: 1800, channels: 3 } }).jpeg({ quality: 60 }).toBuffer();
});
afterAll(() => {
  if (sessions === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = sessions;
  rmSync(root, { recursive: true, force: true });
});
const read = async (session: string, address: string): Promise<Response> => handleChatFile(new Request(`http://127.0.0.1${CHAT_FILE_PATH}?${new URLSearchParams({ session, path: fileURLToPath(address) })}`), { store, shelf });

test('a photo of a web page is opened, made smaller, kept for this chat only, and put whole into the page', async () => {
  const asked: string[] = [];
  const got = await dispatchPagePicture({ from: 'https://pictures.example/250px-Kimchi%20one.jpg?x=1' }, { ...deps, addresses: async () => ['93.184.216.34'],
    fetch: async (url) => { asked.push(url); return asked.length === 1 ? new Response(null, { status: 302, headers: { location: 'https://cdn.example/k.jpg' } }) : new Response(new Uint8Array(photo)); } });
  expect(asked[1]).toBe('https://cdn.example/k.jpg');
  expect(got.output).toContain('1600 x 1200');
  expect(got.output.length).toBeLessThan(300);
  expect((await read('two', got.address!)).status).toBe(403);
  const page = await withPagePictures(`<img src="${got.address}"><div style="background:url(${got.address})">`, async (address) => `data:image/jpeg;base64,${Buffer.from(await (await read('one', address)).arrayBuffer()).toString('base64')}`);
  expect(page.missing).toBe(0);
  expect(page.html).not.toContain('file://');
  const inPage = Buffer.from(/base64,([^"]+)"/.exec(page.html)![1]!, 'base64');
  expect(await sharp(inPage, { failOn: 'truncated' }).stats().then(() => sharp(inPage).metadata())).toMatchObject({ width: 1600, height: 1200, format: 'jpeg' });
});

test('half a file, a page of words, an address inside the house and a missing file give no address', async () => {
  writeFileSync(join(root, 'half.jpg'), photo.subarray(0, photo.length / 2)); writeFileSync(join(root, 'words.png'), '<html>404</html>');
  give('one', join(root, 'half.jpg')); give('one', join(root, 'words.png'));
  for (const from of [join(root, 'half.jpg'), join(root, 'words.png'), join(root, 'none.jpg'), 'photo.jpg', '', root]) {
    const got = await dispatchPagePicture({ from }, deps);
    expect([from, got.address, got.output.startsWith('No picture was taken')]).toEqual([from, undefined, true]);
  }
  let went = 0;
  for (const [from, ip] of [['http://pictures.example/a.jpg', '93.184.216.34'], ['https://router.example/a.jpg', '192.168.0.1'], ['https://127.0.0.1/a.jpg', ''], ['https://[::1]/a.jpg', ''], ['https://me.example/a.jpg', '::ffff:10.0.0.1']] as const)
    expect((await dispatchPagePicture({ from }, { ...deps, addresses: async () => [ip], fetch: async () => { went++; return new Response(new Uint8Array(photo)); } })).address).toBeUndefined();
  expect(went).toBe(0);
});

test('picture data written by hand, and an address without a picture, are counted as missing and never drawn', async () => {
  const hand = `<img src="data:image/jpeg;base64,${'QUJD'.repeat(1000)}">`, dot = '<img src="data:image/png;base64,iVBORw0KGgo=">';
  const page = await withPagePictures(`${hand}${dot}<img src="file:///tmp/elanous-attachments/att-abc-0001/x.jpg">`, async () => null);
  expect(page.missing).toBe(2);
  expect(page.html).not.toContain('QUJD');
  expect(page.html).toContain(dot);
  expect(pagePictureTool.description).toContain('Never write picture data');
});

test('a file given in this chat is taken without a question; another one and a link to it ask first; nobody there means no', async () => {
  const given = join(root, 'given.jpg'), other = join(root, 'private.jpg'), link = join(root, 'link.jpg'), linkToGiven = join(root, 'again.jpg');
  writeFileSync(given, photo); writeFileSync(other, photo); symlinkSync(other, link); symlinkSync(given, linkToGiven);
  give('one', given);
  const turn = (answer: boolean, more: object = {}, during?: () => void) => {
    const asked: string[] = [];
    const ctx = { sessionId: 'one', userText: 'make a card', isAborted: () => false, audience: 'operator', webClient: true, ...more,
      approveTool: async (request: { plain?: { ko: string } }) => { if (!request.plain) return { allowed: true }; asked.push(request.plain.ko); during?.(); return answer ? { allowed: true } : { allowed: false, reason: 'rejected' }; } } as unknown as AcpTurnContext;
    const run = acpApprovalGatedDispatch(ctx, async (_name, args) => dispatchPagePicture(args, deps), new AbortController().signal);
    return { asked, take: async (from: string) => (await run('PagePicture', { from }) as { address?: string }).address };
  };
  const yes = turn(true), no = turn(false);
  for (const path of [given, linkToGiven]) expect(await yes.take(path)).toStartWith('file:');
  expect(yes.asked).toEqual([]);
  // What this tool made here is this chat's own too; another chat is asked about it.
  const made = { from: (await yes.take(given))! };
  expect(pictureToAskAbout(made, deps)).toBeNull();
  expect((await dispatchPagePicture(made, deps)).address).toStartWith('file:');
  expect(pictureToAskAbout(made, { ...deps, chat: 'two' })?.path).toBe(fileURLToPath(made.from));
  for (const path of [other, link, pathToFileURL(link).href]) {
    expect(await no.take(path)).toBeUndefined();
    expect(await yes.take(path)).toStartWith('file:');
  }
  const question = `이 사진을 페이지에 넣을까요? private.jpg · 폴더: ${root}`;
  expect(no.asked).toEqual([question, question, question]); // a link is named by the file it leads to
  expect(yes.asked).toEqual([question, question, question]);
  // The yes was for the file as it was: one changed while the question stood is not taken.
  const changed = turn(true, {}, () => writeFileSync(other, Buffer.concat([photo, Buffer.from('x')])));
  expect(await changed.take(other)).toBeUndefined();
  // Another chat, a member, another program and a scheduled turn: refused without a question. The tool alone refuses as well.
  for (const more of [{ audience: 'member' }, { webClient: undefined }, { promptMeta: { [INPUT_SOURCE_META_KEY]: { kind: 'scheduled' } } }]) {
    const away = turn(true, more);
    expect(await away.take(other)).toBeUndefined();
    expect(away.asked).toEqual([]);
  }
  expect((await dispatchPagePicture({ from: other }, deps)).output).toContain('not given in this chat');
  expect((await dispatchPagePicture({ from: given }, { ...deps, chat: 'two' })).address).toBeUndefined();
});
