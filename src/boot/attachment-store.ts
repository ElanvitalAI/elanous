// WT-N-1 — file attachment store for PWA uploads.
//
// Receives multipart uploads (camera capture, file picker) and writes
// them to `<state>/attachments/<id>/<safe-filename>` so subsequent
// chat / agent turns can reference them by id. The folder carries the id, so the
// file keeps the person's own name wherever it goes on (a site's upload box, a card).
//
// ATTACHMENTS-LEAVE-TMP — the store is the state folder's, beside the conversations, so a restart takes nothing. The files put
// into `/tmp/elanous-attachments` before this stay readable where they are: nothing there is moved. This file alone knows both places.
//
// Scope kept narrow:
//   - Single endpoint ingest (multipart/form-data with `file` field)
//   - Filename sanitised + size capped (10 MB default)
//   - Returns `{ id, path, filename, mediaType, size }` so the PWA
//     can show a toast and the LLM tool layer can later turn the id
//     into an Attachment object.
//   - No metadata DB — directory listing is the source of truth. Who still
//     uses a file, and the 30-day sweep, stand in attachment-keep.ts.

import { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { basename, dirname, join as joinPath, resolve as resolvePath, extname } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

import { sessionRoot } from '../session/session-root.js';

import { ATTACHMENT_MAX_BYTES, TERMINAL_PASTE_KEPT_MS, type AttachmentOrigin } from './attachment-policy.js';

export interface AttachmentStoreEntry {
  id: string;
  path: string;
  filename: string;
  mediaType: string;
  size: number;
  createdAt: number;
}

export function defaultAttachmentBaseDir(): string {
  return joinPath(dirname(sessionRoot()), 'attachments');
}

/** Where uploads were put before. Read, never written; a restart of the computer empties it (not on Windows). */
export const tmpAttachmentDir = (): string => joinPath('/tmp', 'elanous-attachments');

/** The places a file a person handed over may lie, the one of today first. A given folder stands alone. */
export const attachmentDirs = (baseDir?: string): readonly string[] => baseDir ? [baseDir] : [defaultAttachmentBaseDir(), tmpAttachmentDir()];

/** The folder of the pictures pasted into terminals. Its name is none the store gives an attachment. */
const terminalDir = (baseDir: string): string => joinPath(baseDir, 'terminal');

/** The file a person attached, or null when `input` is not one. Read opens it although it lies outside the chat's folder:
 *  the person handed it over. Only a plain file in a folder the store itself names (`att-<time>-<random>/…`), or an older
 *  one directly in the store (`att-<time>-<random>-…`), counts, so a link, a deeper folder or a walk with `..` stays refused. */
export function attachedFilePath(input: string, baseDir?: string): string | null {
  for (const dir of attachmentDirs(baseDir)) {
    const found = attachedIn(input, dir);
    if (found) return found;
  }
  return null;
}

function attachedIn(input: string, baseDir: string): string | null {
  const lexical = resolvePath(input);
  const root = resolvePath(baseDir);
  const folder = dirname(lexical);
  const own = (dirname(folder) === root || dirname(folder) === terminalDir(root)) && /^att-[0-9a-z]+-[0-9a-z]{4}$/u.test(basename(folder));
  if (!own && !(folder === root && /^att-[0-9a-z]+-[0-9a-z]{4}-/u.test(basename(lexical)))) return null;
  try { return (!own || lstatSync(folder).isDirectory()) && lstatSync(lexical).isFile() ? realpathSync(lexical) : null; } catch { return null; }
}

/** Generate a stable, filesystem-safe id. Includes a short timestamp
 *  so listing is roughly chronological without an external index. */
function newAttachmentId(now: number): string {
  const ts = now.toString(36);
  // 4 random base36 chars — ~20 bits, enough to avoid collisions in a
  // single millisecond window across the user's typical fleet.
  const suffix = Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .padStart(4, '0');
  return `att-${ts}-${suffix}`;
}

function sanitiseFilename(raw: string): string {
  // Allow letters and digits of any language + dot + dash + underscore, and the space, brackets, comma and plus of
  // everyday names («견적서 (1).xlsx»); anything else becomes '-'. («견적서.xlsx» once came out as «xlsx»,
  // a name without a kind.) Then collapse sequences of dots (the `..` traversal token
  // is the chief concern, but `....pdf` → `.pdf` is also tidier). Cap
  // at 80 chars so the resulting path stays sane.
  let cleaned = raw.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}._ ()[\],+-]/gu, '-');
  cleaned = cleaned.replace(/\.{2,}/g, '.');
  // Strip leading/trailing dots/dashes — leading dot would create
  // hidden files; Windows drops a trailing dot or space.
  cleaned = cleaned.replace(/^[. -]+/, '').replace(/[. -]+$/, '');
  // A folder takes names up to 255 bytes, and one letter may be four. The end stays: it says what kind of file it is.
  let letters = Array.from(cleaned).slice(-80);
  while (Buffer.byteLength(letters.join('')) > 200) letters = letters.slice(1);
  cleaned = letters.join('').trimStart();
  // Windows opens a device, not a file, under these names.
  if (/^(con|prn|aux|nul|com\d|lpt\d) *(\.|$)/i.test(cleaned)) cleaned = `file-${cleaned}`;
  return cleaned.length > 0 ? cleaned : 'file';
}

function detectMediaType(filename: string, fallback: string): string {
  const ext = extname(filename).toLowerCase();
  switch (ext) {
    case '.jpg': case '.jpeg': return 'image/jpeg';
    case '.png': return 'image/png';
    case '.webp': return 'image/webp';
    case '.gif': return 'image/gif';
    case '.heic': case '.heif': return 'image/heic';
    case '.pdf': return 'application/pdf';
    case '.txt': return 'text/plain';
    case '.md': return 'text/markdown';
    case '.json': return 'application/json';
    default: return fallback || 'application/octet-stream';
  }
}

/** The store is this person's own folder, closed to others, or nothing is put there. */
function ownFolder(root: string): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const there = lstatSync(root);
  if (!there.isDirectory()) throw new Error('the attachment folder is not a folder');
  if (process.platform === 'win32') return;
  if (there.uid !== process.getuid?.()) throw new Error('the attachment folder belongs to somebody else');
  if ((there.mode & 0o077) !== 0) chmodSync(root, 0o700);
}

export interface SaveAttachmentOpts {
  blob: Blob;
  filename: string;
  /** Pasted into a terminal: kept for a week. */
  from?: AttachmentOrigin;
  /** Override base dir (tests). */
  baseDir?: string;
  /** Override max bytes (tests). Default 10 MB. */
  maxBytes?: number;
  /** Override clock for deterministic ids (tests). */
  now?: () => number;
}

export type SaveAttachmentResult =
  | { ok: true; entry: AttachmentStoreEntry }
  | { ok: false; reason: 'too-large' | 'empty' | 'write-failed'; detail?: string };

/** Set around a chat's tool call: the ids of the files made during it, so the chat can note them as its own. */
export const madeFor = new AsyncLocalStorage<Set<string>>();

/** Persist `opts.blob` to disk and return the metadata. Pure-ish:
 *  filesystem write is the only side effect, and tests can redirect
 *  via `baseDir`. */
export async function saveAttachmentBlob(opts: SaveAttachmentOpts): Promise<SaveAttachmentResult> {
  if (opts.blob.size === 0) return { ok: false, reason: 'empty' };
  const cap = opts.maxBytes ?? ATTACHMENT_MAX_BYTES;
  if (opts.blob.size > cap) return { ok: false, reason: 'too-large', detail: `${opts.blob.size} > ${cap}` };

  const now = (opts.now ?? Date.now)();
  const id = newAttachmentId(now);
  const safeName = sanitiseFilename(opts.filename || 'file');
  const store = opts.baseDir ?? defaultAttachmentBaseDir();
  const baseDir = opts.from === 'terminal' ? terminalDir(store) : store;
  const filePath = resolvePath(joinPath(baseDir, id, safeName));
  const root = resolvePath(baseDir);
  if (!filePath.startsWith(root)) {
    return { ok: false, reason: 'write-failed', detail: 'path traversal blocked' };
  }

  let buf: Buffer;
  try {
    const ab = await opts.blob.arrayBuffer();
    buf = Buffer.from(ab);
  } catch (e) {
    return { ok: false, reason: 'write-failed', detail: String(e) };
  }

  try {
    ownFolder(store);
    if (baseDir !== store) ownFolder(baseDir);
    mkdirSync(dirname(filePath), { mode: 0o700 });
    writeFileSync(filePath, buf, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    return { ok: false, reason: 'write-failed', detail: String(e) };
  }

  madeFor.getStore()?.add(id);

  // Each new file is the moment to clear the old pictures of the terminals.
  for (const dir of attachmentDirs(opts.baseDir)) gcAttachments(TERMINAL_PASTE_KEPT_MS, terminalDir(dir));

  const mediaType = detectMediaType(safeName, opts.blob.type);
  return {
    ok: true,
    entry: {
      id,
      path: filePath,
      filename: safeName,
      mediaType,
      size: opts.blob.size,
      createdAt: now,
    },
  };
}

/** The store, if it is a folder of this person's own and no link. In /tmp anybody may have put something else there. */
function ownStore(baseDir: string): boolean {
  try { const there = lstatSync(baseDir); return there.isDirectory() && (process.platform === 'win32' || there.uid === process.getuid?.()); } catch { return false; }
}

const ID_FOLDER = /^att-[0-9a-z]+-[0-9a-z]{4}$/u;

/** DELETED-CHAT-TAKES-ITS-FILES — removes one upload by its id and name: that plain file, then its folder if nothing else is in it.
 *  True when the file is gone from here. */
export function removeUpload(id: string, name: string, baseDir?: string): boolean {
  // Every place, not the first that has it: an old upload has its file in /tmp and its copy on the shelf.
  return attachmentDirs(baseDir).map((dir) => removeFrom(id, name, dir)).includes(true);
}

function removeFrom(id: string, name: string, baseDir: string): boolean {
  if (!ID_FOLDER.test(id) || !name || basename(name) !== name || !ownStore(baseDir)) return false;
  for (const file of [joinPath(baseDir, id, name), joinPath(baseDir, `${id}-${name}`)]) {
    try {
      const folder = dirname(file);
      if (!lstatSync(folder).isDirectory() || !lstatSync(file).isFile()) continue;
      unlinkSync(file);
      if (folder !== resolvePath(baseDir) && basename(folder) === id && readdirSync(folder).length === 0) rmdirSync(folder);
      return true;
    } catch { /* not in this form, or gone already */ }
  }
  return false;
}

/** Of these uploads the ones older than `maxAgeMs`: removed, and which. A folder counts only when it has a name of the store and holds
 *  nothing but plain files, all of that age: a link, a deeper folder or a younger file leaves all of it alone. */
export function sweepUploads(ids: readonly string[], maxAgeMs: number, baseDir?: string, now = Date.now()): string[] {
  return [...new Set(attachmentDirs(baseDir).flatMap((dir) => sweepIn(ids, maxAgeMs, dir, now)))];
}

function sweepIn(ids: readonly string[], maxAgeMs: number, baseDir: string, now: number): string[] {
  if (!ownStore(baseDir)) return [];
  return ids.filter((id) => {
    const folder = joinPath(baseDir, id);
    try {
      if (!ID_FOLDER.test(id) || !lstatSync(folder).isDirectory() || lstatSync(folder).mtimeMs > now - maxAgeMs) return false;
      const files = readdirSync(folder).map((name) => joinPath(folder, name));
      if (!files.every((file) => lstatSync(file).isFile() && lstatSync(file).mtimeMs <= now - maxAgeMs)) return false;
      for (const file of files) unlinkSync(file);
      rmdirSync(folder);
      return true;
    } catch { return false; } // one bad entry never stops the rest
  });
}

/** Unlinks the files of `baseDir` older than `maxAgeMs` and returns how many: the pictures pasted into terminals, after a week. What
 *  was attached to a chat goes by `sweepUploads`, which asks first who still uses it. Best effort: one bad entry never stops the
 *  rest. An id whose file is gone resolves to null, and the card then says so. */
export function gcAttachments(maxAgeMs: number, baseDir?: string): number {
  const dir = baseDir ?? defaultAttachmentBaseDir();
  if (!existsSync(dir)) return 0;
  let stat;
  try {
    stat = statSync(dir);
  } catch {
    return 0;
  }
  if (!stat.isDirectory()) return 0;
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of entries) {
    if (!name.startsWith('att-')) continue;
    const filePath = resolvePath(joinPath(dir, name));
    const root = resolvePath(dir);
    if (!filePath.startsWith(root)) continue;
    try {
      const fileStat = lstatSync(filePath);
      if (fileStat.isDirectory()) {
        // One attachment's folder: its age is its file's. A folder just made and still empty is an upload under way.
        const before = removed;
        for (const inner of readdirSync(filePath)) {
          const one = joinPath(filePath, inner);
          const innerStat = lstatSync(one);
          if (innerStat.isFile() && innerStat.mtimeMs < cutoff) { unlinkSync(one); removed += 1; }
        }
        if ((removed > before || fileStat.mtimeMs < cutoff) && readdirSync(filePath).length === 0) rmdirSync(filePath);
        continue;
      }
      if (!fileStat.isFile()) continue;
      if (fileStat.mtimeMs < cutoff) {
        unlinkSync(filePath);
        removed += 1;
      }
    } catch {
      /* per-file errors swallowed — sweep continues */
    }
  }
  return removed;
}

/** Resolve `id` (just the prefix, e.g. `att-...-...`) to its on-disk
 *  path. Used by the GET endpoint to verify the file exists before
 *  serving. Returns null when the id doesn't match anything. */
export function resolveAttachmentPath(id: string, baseDir?: string): string | null {
  if (!/^att-[a-z0-9]+-[a-z0-9]+$/.test(id)) return null;
  for (const dir of attachmentDirs(baseDir)) {
    const found = resolveIn(id, dir);
    if (found) return found;
  }
  return null;
}

function resolveIn(id: string, dir: string): string | null {
  // List the dir + match the id prefix. Cheap for dirs with <1000
  // entries; if attachment volume grows, swap for a sidecar index.
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return null;
    const own = [dir, terminalDir(dir)].map((root) => joinPath(root, id)).find((path) => existsSync(path)) ?? joinPath(dir, id);
    if (existsSync(own) && lstatSync(own).isDirectory()) {
      const file = readdirSync(own).map((name) => resolvePath(joinPath(own, name))).find((path) => lstatSync(path).isFile());
      return file ?? null;
    }
    const matches = readdirSync(dir).filter((f) => f.startsWith(`${id}-`));
    if (matches.length === 0) return null;
    const candidate = resolvePath(joinPath(dir, matches[0]!));
    const root = resolvePath(dir);
    if (!candidate.startsWith(root)) return null;
    return candidate;
  } catch {
    return null;
  }
}
