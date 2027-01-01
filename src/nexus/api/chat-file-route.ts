// CHAT-FILE-OPENS — GET /v1/chat-files/raw?session=<chat>&path=<place>: a file handed over in this very chat, or one the AI put beside it.
// The rule is the attachments' own: a plain file in a folder the store itself names, one step deep, no link followed. And the folder's
// attachment must be marked as this chat's (attachment-keep.ts). `made=screen` and `made=<n>` (CHAT-EDITS-A-PICTURE): the copy to show and
// the n-th part of the whole, only of a picture a tool of ours made in this chat; a tool's answer that names another file opens nothing. Any other place on the disk is refused. Owner-only: the caller checks.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { givenIn, keptShelf, madeIn } from '../../boot/attachment-keep.js';
import { attachedFilePath, attachmentDirs } from '../../boot/attachment-store.js';
import { debug } from '../../debug/log.js';
import { loadProjectKnowledgePolicy } from '../../project/project-knowledge.js';
import { sessionRoot } from '../../session/index.js';
import { PICTURE_PART_BYTES } from '../../works/made-picture.js';
import { screenCopy } from '../../works/made-picture-screen.js';

export const CHAT_FILE_PATH = '/v1/chat-files/raw';
const KIND: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json',
};
const say = (error: string, status: number): Response => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });

export async function handleChatFile(req: Request, deps: { readonly store?: string; readonly shelf?: string } = {}): Promise<Response> {
  if (req.method !== 'GET') return say('method-not-allowed', 405);
  const ask = new URL(req.url).searchParams, session = ask.get('session') ?? '', place = ask.get('path') ?? '', made = ask.get('made');
  const stores = attachmentDirs(deps.store).map((dir) => resolve(dir)), shelf = deps.shelf ?? keptShelf(sessionRoot());
  // macOS names /tmp also /private/tmp; both are the store.
  const asked = resolve(stores.some((dir) => place.startsWith(`/private${dir}/`)) ? place.slice('/private'.length) : place), id = basename(dirname(asked)), name = basename(asked);
  const store = stores.find((dir) => dirname(dirname(asked)) === dir);
  if (!session || !store || !givenIn(shelf, id, `chat:${session}`)) {
    debug.log('chat.file', 'refused', { session });
    return say('not-of-this-chat', 403);
  }
  if (made !== null && (!/^(?:screen|\d{1,3})$/.test(made) || !madeIn(shelf, `chat:${session}`, place, deps.store))) return say('not-made-here', 403);
  // A restart empties the first shelf; what the person handed over stands on the second.
  const real = attachedFilePath(asked, store) ?? attachedFilePath(join(shelf, id, name), shelf);
  if (!real) return say('not-found', 404);
  let file;
  try { file = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return say('not-found', 404); }
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return say('not-found', 404);
    if (stat.size > loadProjectKnowledgePolicy().maxChatRawBytes) return say('too-big', 413);
    debug.log('chat.file', 'served', { session, bytes: stat.size });
    const bytes = await file.readFile(), copy = made === 'screen' ? await screenCopy(bytes) : null;
    const body = copy ?? (made && made !== 'screen' ? bytes.subarray(Number(made) * PICTURE_PART_BYTES, (Number(made) + 1) * PICTURE_PART_BYTES) : bytes);
    // Anything that could run as a page of the app goes out as bytes to save.
    return new Response(new Uint8Array(body), { headers: { 'content-type': copy ? 'image/webp' : KIND[extname(name).toLowerCase()] ?? 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' } });
  } finally { await file.close(); }
}
