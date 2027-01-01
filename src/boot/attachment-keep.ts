// SHARED-FILES-OUTLIVE-A-RESTART — a file that a saved chat or a room refers to stays on the shelf beside the conversations:
// `<state>/attachments/<id>/<name>`. A new upload is put there at once (ATTACHMENTS-LEAVE-TMP); one from before that lies in /tmp,
// which a restart empties, and is copied to the shelf when a line names it.
// Who refers to it stands as empty marks in `<state>/attachments/.refs/<id>/`; when the last mark goes, the file goes.
// Best effort: a file that cannot be kept never stops a line from being saved; the card then says that the file is gone.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { ATTACHMENT_MAX_BYTES, UNUSED_ATTACHMENT_KEPT_MS } from './attachment-policy.js';
import { attachmentDirs, removeUpload, resolveAttachmentPath, sweepUploads } from './attachment-store.js';

const ID = /\batt-[0-9a-z]+-[0-9a-z]{4}\b/g;
const mark = (owner: string): string => encodeURIComponent(owner).replace(/\./g, '%2E').slice(0, 200);
/** The name of the mark that says «this chat was given the file». */
export const chatMark = (chat: string): string => mark(`chat:${chat}`);
export const keptShelf = (sessionsRoot: string): string => join(dirname(sessionsRoot), 'attachments');

/** Keeps the files whose ids stand in `text` for `owner` (`chat:<id>` or `room:<id>:<message>`). An id without a file is no file. */
export function keepAttachments(shelf: string, owner: string, text: string, from?: string): void {
  for (const id of new Set(text.match(ID) ?? [])) {
    try {
      const file = resolveAttachmentPath(id, from) ?? resolveAttachmentPath(id, shelf);
      if (!file || !lstatSync(file).isFile() || lstatSync(file).size > ATTACHMENT_MAX_BYTES) continue;
      // The mark first: a file without a mark would stay for ever.
      mkdirSync(join(shelf, '.refs', id), { recursive: true, mode: 0o700 });
      writeFileSync(join(shelf, '.refs', id, mark(owner)), '', { mode: 0o600 });
      const to = join(shelf, id, basename(dirname(file)) === id ? basename(file) : basename(file).slice(id.length + 1));
      if (existsSync(to)) continue;
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      const half = join(shelf, '.refs', `${id}.${process.pid}.half`);
      copyFileSync(file, half); renameSync(half, to);
    } catch (error) {
      debug.log('attachments.keep', 'failed', { id, error: String(error) });
      if (!givenIn(shelf, id, owner)) handedOn(shelf, id); // without a mark nothing would hold it
    }
  }
}

/** Was this attachment handed over in the chat or room `owner`? */
export const givenIn = (shelf: string, id: string, owner: string): boolean => /^att-[0-9a-z]+-[0-9a-z]{4}$/.test(id) && existsSync(join(shelf, '.refs', id, mark(owner)));

/** Was `owner` the first to be given this attachment? A later line that only names another chat's file gets a mark too,
 *  so a mark alone does not say whose the file is; a mark's birth does. */
export function givenFirstIn(shelf: string, id: string, owner: string): boolean {
  if (!givenIn(shelf, id, owner)) return false;
  try {
    const marks = join(shelf, '.refs', id), born = (name: string): number => lstatSync(join(marks, name)).birthtimeMs;
    const own = born(mark(owner));
    return readdirSync(marks).every((name) => name === mark(owner) || born(name) > own);
  } catch { return false; }
}

/** DELETED-CHAT-TAKES-ITS-FILES — the first shelf is one place for every state folder of this computer (a second profile, a test), and
 *  a service knows only its own conversations. So it removes there only what it wrote down when it took the upload in. What came
 *  before this list, from elsewhere, or went on to somebody who leaves no mark (a letter, a seat) is not on it and is never removed. */
const taken = (shelf: string, id = ''): string => join(shelf, '.taken', id);
export function noteTaken(shelf: string, id: string): void {
  if (!/^att-[0-9a-z]+-[0-9a-z]{4}$/.test(id)) return;
  try { mkdirSync(taken(shelf), { recursive: true, mode: 0o700 }); writeFileSync(taken(shelf, id), '', { mode: 0o600 }); }
  catch (error) { debug.log('attachments.keep', 'not-noted', { id, error: String(error) }); }
}
const forget = (shelf: string, id: string): void => { if (/^att-[0-9a-z]+-[0-9a-z]{4}$/.test(id)) rmSync(taken(shelf, id), { force: true }); };
/** From now on this upload is not ours to remove. A new upload lies on the shelf itself, so it also gets a mark no chat takes away:
 *  otherwise the last chat's deletion would take the file a letter or a seat still names. */
export function handedOn(shelf: string, id: string): void {
  try {
    forget(shelf, id);
    if (!/^att-[0-9a-z]+-[0-9a-z]{4}$/.test(id) || !existsSync(join(shelf, id))) return;
    mkdirSync(join(shelf, '.refs', id), { recursive: true, mode: 0o700 });
    writeFileSync(join(shelf, '.refs', id, 'handed'), '', { mode: 0o600 });
  } catch (error) { debug.log('attachments.keep', 'still-noted', { id, error: String(error) }); }
}

/** CHAT-EDITS-A-PICTURE — the pictures a tool of ours made in this chat. The mark holds the file's name and is written by that tool alone:
 *  a line that only names a file leaves a mark in `.refs`, never one here. */
const madeMark = (shelf: string, id: string, owner: string): string => join(shelf, '.made', id, mark(owner));
export function noteMade(shelf: string, owner: string, place: string): void {
  const id = basename(dirname(place));
  if (!/^att-[0-9a-z]+-[0-9a-z]{4}$/.test(id)) return;
  mkdirSync(join(shelf, '.made', id), { recursive: true, mode: 0o700 });
  writeFileSync(madeMark(shelf, id, owner), basename(place), { mode: 0o600 });
}
/** Is `place`, as it is written, a picture made in `owner`? One step deep in a folder the store names; nothing is resolved, so no `..`. */
export function madeIn(shelf: string, owner: string, place: string, from?: string): boolean {
  const id = basename(dirname(place)), name = basename(place);
  if (!/^att-[0-9a-z]+-[0-9a-z]{4}$/.test(id) || !attachmentDirs(from).some((dir) => join(dir, id, name) === place)) return false;
  try { return readFileSync(madeMark(shelf, id, owner), 'utf8') === name; } catch { return false; }
}

/** The files of the shelf that are `owner`'s own: uploaded, shared or made there first. Only plain files in plain folders, each by
 *  its full name, so a link somebody put there opens nothing. */
export function filesOf(shelf: string, owner: string): string[] {
  let ids: string[];
  try { ids = readdirSync(join(shelf, '.refs')); } catch { return []; }
  const root = (() => { try { return realpathSync(shelf); } catch { return shelf; } })();
  return ids.filter((id) => givenFirstIn(shelf, id, owner)).flatMap((id) => [[id], ['terminal', id]]).flatMap((parts) => {
    try {
      const folder = join(root, ...parts);
      if (!lstatSync(folder).isDirectory()) return [];
      // A command may name the folder either way; the closed place checks the one the computer resolves it to.
      return readdirSync(folder).filter((name) => lstatSync(join(folder, name)).isFile()).flatMap((name) => [...new Set([join(folder, name), join(shelf, ...parts, name)])]);
    } catch { return []; }
  });
}

/** The owner is gone (a deleted chat, a deleted line of a room): its marks go, and with the last mark the file, here and, if this
 *  service took it in, where it was first put (`from`). */
export function releaseAttachments(shelf: string, owners: readonly string[], from?: string): void {
  let ids: string[];
  try { ids = readdirSync(join(shelf, '.refs')); } catch { return; }
  for (const id of ids) {
    const marks = join(shelf, '.refs', id);
    try {
      if (!lstatSync(marks).isDirectory()) continue;
      let gone = false;
      for (const owner of owners) if (existsSync(join(marks, mark(owner)))) { unlinkSync(join(marks, mark(owner))); gone = true; }
      if (gone) for (const owner of owners) rmSync(madeMark(shelf, id, owner), { force: true });
      if (!gone || readdirSync(marks).length) continue;
      const names = existsSync(join(shelf, id)) ? readdirSync(join(shelf, id)) : [];
      const first = !existsSync(taken(shelf, id)) ? 0 : names.filter((name) => removeUpload(id, name, from)).length;
      rmSync(marks, { recursive: true, force: true });
      rmSync(join(shelf, id), { recursive: true, force: true });
      rmSync(join(shelf, '.made', id), { recursive: true, force: true });
      if (first) forget(shelf, id);
      debug.log('attachments.keep', 'released', { id, first });
    } catch (error) { debug.log('attachments.keep', 'release-failed', { id, error: String(error) }); }
  }
}

/** Removes what this service took in 30 days ago or earlier and no chat or room uses. */
export function sweepAttachments(shelf: string, from?: string, now?: number): number {
  let ids: string[];
  try { ids = readdirSync(taken(shelf)); } catch { return 0; }
  const used = (id: string): boolean => { try { return readdirSync(join(shelf, '.refs', id)).length > 0; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; } };
  const removed = sweepUploads(ids.filter((id) => !used(id)), UNUSED_ATTACHMENT_KEPT_MS, from, now);
  for (const id of ids) if (!resolveAttachmentPath(id, from)) forget(shelf, id); // gone, also by a restart, which empties /tmp
  if (removed.length) debug.log('attachments.sweep', 'removed', { removed: removed.length });
  return removed.length;
}
