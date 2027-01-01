// SHARED-PICTURE-IS-SEEN — a picture or a file handed over without words (the phone's share sheet) is kept as a line
// «[attached] <path>». The turn that answers gets the picture itself, and may open the file with its own Read, so the AI
// never needs a command (and a permission question) to look at what the person just gave it.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';

import { conversationAttachment, rememberConversationAttachments } from '../browser-shared/browser-file-authority.js';
import { debug } from '../debug/log.js';
import { jpegOfHeic } from '../image/heic.js';
import { normalizeRequestImage } from '../image/request-image-normalize.js';
import type { ContentBlock, LLMMessage } from '../llm.js';
import { sessionRoot } from '../session/index.js';
import { givenFirstIn, keptShelf } from './attachment-keep.js';
import { ATTACHMENT_MAX_BYTES } from './attachment-policy.js';
import { handDrawn, handDrawnNote } from './hand-drawn.js';
import { attachedFilePath, attachmentDirs, resolveAttachmentPath } from './attachment-store.js';

const PICTURES_AT_MOST = 10; // not-policy: as many as one message of the chat takes (MAX_CHAT_FILES)
// «[attached] <path>» as the share sheet and the chat box write it, «[attached image path: <path>]» as a picture sent with words is kept.
const LINE = /^\[attached(?:\] (.+)| image path: (.+)\])$/gm;
const KIND: Readonly<Record<string, string>> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heic' };

const textOf = (content: LLMMessage['content']): string =>
  typeof content === 'string' ? content : content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

const LATER_LONG_SIDE = 1600; // not-policy: a picture already answered about goes along as a smaller copy
type Picture = Extract<ContentBlock, { type: 'image' }>;

/** The picture as this request carries it: a kind the model takes, and small once it has been answered about. */
async function asSent(picture: Picture, later: boolean): Promise<Picture | null> {
  let { mediaType, base64 } = picture;
  if (mediaType === 'image/heic' || mediaType === 'image/heif') {
    const jpeg = await jpegOfHeic(Buffer.from(base64, 'base64'));
    if (!jpeg) return null;
    mediaType = 'image/jpeg'; base64 = jpeg.toString('base64');
  }
  if (!later && base64 === picture.base64) return picture; // the request's own budget looks after a new picture
  const small = await normalizeRequestImage(Buffer.from(base64, 'base64'), { mediaType, ...(later ? { maxDimension: LATER_LONG_SIDE } : {}), source: 'shared-picture' });
  return small.kind === 'image' ? { type: 'image', mediaType: small.mediaType, base64: small.base64 } : null;
}

export const SHARED_PICTURE_NOTE = '(Above: the picture the person handed over. Look at it directly; do not run a command or search for a tool to open it. If you cannot see it, say so in one sentence. When the person asks to translate after this, they mean the words written in the picture, all of them, unless they say otherwise.)';

// PICTURE-GOES-WITH-A-LATER-QUESTION — uploads from before lie in /tmp, which a restart empties. What a saved chat was
// given also stands on the shelf beside the conversations, with a mark for each chat that holds it (attachment-keep).
const STORE_ID = /(?:^|[\\/])(att-[0-9a-z]+-[0-9a-z]{4})(?:[\\/]|-)[^\\/]+$/;
export const PICTURE_GONE_NOTE = '(A picture named above was deleted from this computer, so it cannot be seen any more. If the person asks about it, answer at once with one sentence, in their language: «사진 파일이 지워져서 다시 볼 수 없어요. 한 번 더 보내 주세요.» Never ask them to describe it.)';

/** The file a line names: this chat's kept copy if it was given here, else the store's. `handed`: the chat was the first given it
 *  and has the kept copy, which together stand for the record of a chat from before records were written. */
function lineFile(path: string, sessionId: string, baseDir?: string): { readonly file: string | null; readonly id: string | null; readonly handed: boolean } {
  const id = STORE_ID.exec(path)?.[1] ?? null;
  // Only a file of the attachment store: a line naming any other place stays words.
  const stored = attachedFilePath(path, baseDir);
  if (!id || (!stored && !attachmentPlace(path, baseDir))) return { file: stored, id: stored ? id : null, handed: false };
  const shelf = keptShelf(sessionRoot());
  const found = givenFirstIn(shelf, id, `chat:${sessionId}`) ? resolveAttachmentPath(id, shelf) : null;
  const kept = found && basename(path).endsWith(basename(found)) ? attachedFilePath(found, shelf) : null;
  return { file: kept ?? stored, id, handed: kept !== null };
}

/** Whether a path names a place inside the store, whether or not a file is there. */
const attachmentPlace = (path: string, baseDir?: string): boolean => {
  const folder = dirname(resolvePath(path));
  return attachmentDirs(baseDir).map((dir) => resolvePath(dir)).some((root) => folder === root || dirname(folder) === root || dirname(dirname(folder)) === root);
};

/**
 * The messages for the model, with the pictures named in the person's own lines put in as pictures. The kept history is
 * not changed. Only call it for a turn of the person who owns this computer: a line of text must not open a file for
 * anybody else. A file handed over since the last answer is noted as this conversation's, as the chat's own box does.
 */
export async function withSharedPictures(messages: readonly LLMMessage[], sessionId: string, baseDir?: string): Promise<LLMMessage[]> {
  let answered = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === 'assistant') { answered = i; break; }
  const out = [...messages];
  let room = PICTURES_AT_MOST;
  // Newest first, so the latest pictures are the ones kept when a long chat holds more than the limit.
  for (let i = out.length - 1; i >= 0; i--) {
    const message = out[i]!;
    if (message.role !== 'user') continue;
    const drawn = handDrawnNote(textOf(message.content), i < answered);
    if (Array.isArray(message.content) && message.content.some((block) => block.type === 'image')) {
      room -= message.content.filter((block) => block.type === 'image').length;
      const content: ContentBlock[] = [];
      for (const block of message.content) {
        content.push(block.type !== 'image' ? block : await asSent(block, i < answered) ?? { type: 'text', text: '[a picture here could not be sent]' });
      }
      out[i] = { ...message, content: drawn ? [...content, { type: 'text', text: drawn }] : content };
      // The share door sends the picture itself beside its line: the file is this chat's from now on, as it is without the picture.
      if (i > answered) for (const found of textOf(message.content).matchAll(LINE)) {
        const path = (found[1] ?? found[2])!.trim(), { file } = lineFile(path, sessionId, baseDir);
        if (file && !conversationAttachment(sessionId, resolvePath(path))) rememberConversationAttachments(sessionId, [{ type: 'resource_link', uri: pathToFileURL(existsSync(path) ? path : file).href }]);
      }
      continue;
    }
    const seen = new Set<string>();
    const pictures: ContentBlock[] = [];
    let gone = false;
    for (const found of textOf(message.content).matchAll(LINE)) {
      const path = (found[1] ?? found[2])!.trim();
      if (seen.has(path)) continue;
      seen.add(path);
      const mediaType = KIND[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
      try {
        const { file: real, id, handed } = lineFile(path, sessionId, baseDir);
        if (!real) { if (mediaType && id) gone = true; continue; }
        if (!conversationAttachment(sessionId, resolvePath(path))) {
          // An old line with neither a record nor the chat's mark: the file changed, or was never this chat's.
          if (i < answered && !handed) continue;
          rememberConversationAttachments(sessionId, [{ type: 'resource_link', uri: pathToFileURL(existsSync(path) ? path : real).href }]);
        }
        if (!mediaType || room <= 0 || statSync(real).size > ATTACHMENT_MAX_BYTES) continue;
        const picture = await asSent({ type: 'image', mediaType, base64: readFileSync(real).toString('base64') }, i < answered);
        if (!picture) continue;
        pictures.push(picture);
        room -= 1;
      } catch (error) {
        debug.log('chat.shared-picture', 'unread', { sessionId, error: String(error) });
      }
    }
    if (!pictures.length && !gone) continue;
    const words: ContentBlock[] = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : [...message.content];
    out[i] = { ...message, content: [...words, ...pictures, ...(pictures.length ? [{ type: 'text' as const, text: SHARED_PICTURE_NOTE }, ...(drawn ? [{ type: 'text' as const, text: drawn }] : [])] : []), ...(gone ? [{ type: 'text' as const, text: PICTURE_GONE_NOTE }] : [])] };
    debug.log('chat.shared-picture', pictures.length ? 'given' : 'gone', { sessionId, pictures: pictures.length, gone });
  }
  return out;
}

/** The sheets of the newest message of this talk that has any drawn by hand, for the tool that draws them cleanly. */
export async function latestSketch(messages: readonly LLMMessage[], sessionId: string, baseDir?: string): Promise<Picture[]> {
  const found = [...messages].reverse().find((message) => message.role === 'user' && handDrawn(textOf(message.content)).some((one) => one.kind === 'drawing'));
  if (!found) return [];
  const pages = new Set(handDrawn(textOf(found.content)).filter((one) => one.kind === 'drawing').map((one) => one.at));
  const [seen] = await withSharedPictures([found], sessionId, baseDir);
  const pictures = Array.isArray(seen!.content) ? seen!.content.filter((block): block is Picture => block.type === 'image') : [];
  // One of the message's pictures could not be read: which is which is no longer sure, so all of them go along.
  const named = [...textOf(found.content).matchAll(LINE)].filter((line) => KIND[(line[1] ?? line[2])!.trim().split('.').at(-1)!.toLowerCase()]).length;
  return pictures.length === named ? pictures.filter((_, i) => pages.has(i + 1)) : pictures;
}
