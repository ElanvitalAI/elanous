// PAGE-PICTURE-IS-WHOLE — a photo for a page of a chat. 12-29: asked for a card with the first picture of a web page, the model wrote the
// photo's 4,160 letters of data itself, wrote them wrong, and said it was done over a gray block. Now a tool fetches or reads the picture,
// opens it to the last line, keeps it as this chat's own and gives a short address; the chat puts the bytes in (src/acp/page-pictures.ts).
import { AsyncLocalStorage } from 'node:async_hooks';
import { realpathSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { readFile, stat } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import { basename, dirname, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { givenFirstIn, keepAttachments, keptShelf } from '../boot/attachment-keep.js';
import { ATTACHMENT_MAX_BYTES } from '../boot/attachment-policy.js';
import { attachedFilePath, saveAttachmentBlob } from '../boot/attachment-store.js';
import { conversationAttachment, exactFile, sameFile, type ConversationFile } from '../browser-shared/browser-file-authority.js';
import { debug } from '../debug/log.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { sessionRoot } from '../session/index.js';
import type { AskWords } from '../shell-primitive/closed-place.js';

export const pagePictureTool: LLMToolSpec = {
  name: 'PagePicture',
  description: 'Takes a photo or picture for a page, card or poster you write in this chat: one of a web page (its https address, for example the src of an <img>; when the page names several sizes in srcset, the largest) or a file of the person (its whole path; one that was not given in this chat is asked about first). '
    + 'Use it EVERY time a page is to show a real picture. It opens the picture to check it, makes it a fitting size and gives an address: write that address as the src of the <img>, exactly as given. '
    + 'Never write picture data (data:image/…;base64) yourself: it comes out broken. When it says no, the page has no picture: say so, or make the page without one.',
  parameters: { type: 'object', additionalProperties: false, required: ['from'], properties: { from: { type: 'string', description: 'https address or whole path of the picture' } } },
};

const LONG_SIDE = 1600; // not-policy: sharp on a wide screen, small enough for a page that is sent around
const WAIT_MS = 20_000; // not-policy: one picture
const inside = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const) inside.addSubnet(net, bits);
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) inside.addSubnet(net, bits, 'ipv6');

export interface PagePictureDeps {
  readonly chat: string;
  readonly store?: string;
  readonly shelf?: string;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readonly addresses?: (host: string) => Promise<readonly string[]>;
}

// The words of a web page can make the model name any picture of this computer. A file given or made in this very chat is taken without a
// question; for every other one the person is asked (core-turn-bridge.ts), and the yes holds for that one file as it was then.
const saidYes = new AsyncLocalStorage<ConversationFile>();
export const withPictureYes = <T>(file: ConversationFile, run: () => T): T => saidYes.run(file, run);

export const placeOf = (args: Record<string, unknown>): string | null => {
  const from = typeof args.from === 'string' ? args.from.trim() : '';
  if (/^https?:/iu.test(from)) return null;
  try { const place = /^file:/iu.test(from) ? fileURLToPath(from) : from; return isAbsolute(place) ? place : null; } catch { return null; }
};
/** Was the file at this real place given or made in this chat? macOS names /tmp and /var a second time under /private. */
export function ofThisChat(real: string, deps: Pick<PagePictureDeps, 'chat' | 'store' | 'shelf'>): boolean {
  for (const place of new Set([real, real.replace(/^\/private(?=\/(?:tmp|var)\/)/u, '')])) {
    if (conversationAttachment(deps.chat, place)) return true;
    if (attachedFilePath(place, deps.store) && givenFirstIn(deps.shelf ?? keptShelf(sessionRoot()), basename(dirname(place)), `chat:${deps.chat}`)) return true;
  }
  return false;
}
/** The file the person must be asked about, at its real place (a link is followed first); null = none, or nothing to open. */
export function pictureToAskAbout(args: Record<string, unknown>, deps: PagePictureDeps): ConversationFile | null {
  const place = placeOf(args);
  if (!place) return null;
  try { const real = realpathSync(place); return ofThisChat(real, deps) ? null : exactFile(real); } catch { return null; }
}
export const pictureQuestion = (file: ConversationFile): AskWords => {
  const name = basename(file.path).replace(/\s+/gu, ' ').slice(0, 120), folder = dirname(file.path).replace(/\s+/gu, ' ').slice(-160); // not-policy: one line of a card
  return { en: `Shall I put this picture into the page? ${name} · Folder: ${folder}`, ko: `이 사진을 페이지에 넣을까요? ${name} · 폴더: ${folder}` };
};
const no = (why: string): { output: string } => ({ output: `No picture was taken: ${why}` });

/** Only pictures of the internet: an address inside the house (a router, this computer) is not one. */
async function fetched(from: string, deps: PagePictureDeps): Promise<Buffer | string> {
  const get = deps.fetch ?? fetch, addresses = deps.addresses ?? (async (host: string) => (await lookup(host, { all: true })).map((one) => one.address));
  const signal = AbortSignal.timeout(WAIT_MS);
  for (let at = from, hop = 0; hop < 6; hop++) {
    const url = new URL(at), host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol !== 'https:' || url.username || url.password) return 'only an https address of the internet can be taken.';
    const places = isIP(host) ? [host] : await addresses(host);
    if (!places.length || places.some((ip) => inside.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4') || /^::ffff:/iu.test(ip))) return 'that address is not on the internet.';
    const answer = await get(at, { redirect: 'manual', signal, headers: { accept: 'image/*', 'user-agent': 'Mozilla/5.0 (compatible; Elanous)' } });
    const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get('location') : null;
    if (next) { at = new URL(next, at).href; continue; }
    if (!answer.ok) return `the site answered ${answer.status}.`;
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of answer.body ?? []) { size += part.length; if (size > ATTACHMENT_MAX_BYTES) return 'it is too large.'; parts.push(part); }
    return Buffer.concat(parts);
  }
  return 'the site sends on and on to other addresses.';
}

export async function dispatchPagePicture(args: Record<string, unknown>, deps: PagePictureDeps): Promise<{ output: string; address?: string }> {
  const from = typeof args.from === 'string' ? args.from.trim() : '';
  let bytes: Buffer | string;
  try {
    if (/^https?:/iu.test(from)) bytes = await fetched(from, deps);
    else {
      const place = placeOf(args);
      if (!place) return no('give an https address or the whole path of a file.');
      const real = realpathSync(place), yes = saidYes.getStore();
      if (!ofThisChat(real, deps) && !(yes?.path === real && sameFile(yes))) {
        debug.log('chat.page-picture', 'not-of-this-chat', { chat: deps.chat });
        return no('that file was not given in this chat, and nobody could be asked here. Ask the person to attach the picture.');
      }
      const file = await stat(real);
      bytes = !file.isFile() ? 'that is not a file.' : file.size > ATTACHMENT_MAX_BYTES ? 'it is too large.' : await readFile(real);
    }
  } catch (error) {
    debug.log('chat.page-picture', 'unread', { error: String(error).slice(0, 200) });
    return no((error as { name?: string }).name === 'TimeoutError' ? 'the site did not answer in time.' : 'it could not be read there.');
  }
  if (typeof bytes === 'string') return no(bytes);
  let made: { data: Buffer; info: { width: number; height: number } }, kind: 'jpg' | 'png';
  try {
    const { default: sharp } = await import('sharp');
    // Every line of the picture is opened here: half a file fails, whatever its name says.
    const picture = sharp(bytes, { failOn: 'truncated' }).rotate().resize({ width: LONG_SIDE, height: LONG_SIDE, fit: 'inside', withoutEnlargement: true });
    kind = (await sharp(bytes).metadata()).hasAlpha ? 'png' : 'jpg';
    made = await (kind === 'png' ? picture.png() : picture.jpeg({ quality: 85 })).toBuffer({ resolveWithObject: true });
  } catch (error) {
    debug.log('chat.page-picture', 'not-a-picture', { bytes: bytes.length, error: String(error).slice(0, 200) });
    return no('what is there cannot be opened as a picture (JPEG, PNG, WebP, GIF or SVG).');
  }
  const word = basename((/^https?:/iu.test(from) ? new URL(from).pathname : from).replaceAll('\\', '/')).replace(/\.[^.]*$/u, '').replace(/[^A-Za-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40) || 'picture';
  const saved = await saveAttachmentBlob({ blob: new Blob([new Uint8Array(made.data)]), filename: `${word}.${kind}`, ...(deps.store ? { baseDir: deps.store } : {}) });
  if (!saved.ok) return no('it could not be kept on this computer.');
  keepAttachments(deps.shelf ?? keptShelf(sessionRoot()), `chat:${deps.chat}`, saved.entry.path, deps.store);
  const address = pathToFileURL(saved.entry.path).href;
  debug.log('chat.page-picture', 'kept', { id: saved.entry.id, width: made.info.width, height: made.info.height, bytes: made.data.length });
  return { address, output: `The picture is here and opens (${made.info.width} x ${made.info.height}). Write it in the page as <img src="${address}">, exactly so.` };
}
