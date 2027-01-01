// The documents of a project folder: found, read and written. Nothing outside the folder, nothing through a link, no file named like a key.
// A write goes to a file of its own beside the document and takes its place in one step; a document changed since it was read is refused.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SENSITIVE_PATTERNS } from '../../boot/daemon-tools/path-guard.js';
import { officeWordMarkdown } from './office-read.js';
import { extractPptxBytes } from '../../extractors-pptx.js';
import { extractHwpxBytes } from '../../extractors-hwpx.js';
import { docEditable, docKind, docPicture, type DocKind } from './doc-kinds.js';

export interface DocFile { readonly path: string; readonly kind: DocKind; readonly bytes: number; readonly changedAt: string; readonly editable: boolean }
export type DocRefusal = 'gone' | 'too-large' | 'outside' | 'not-a-document';
type No<R extends string> = { readonly ok: false; readonly reason: R };
export type DocBytes = { readonly ok: true; readonly path: string; readonly bytes: Buffer; readonly version: string };

export const TEXT_MOST = 5 * 1024 * 1024; // not-policy: a text a person reads; a drawing with pictures in it stays far below
export const BYTES_MOST = 50 * 1024 * 1024; // not-policy: a long scanned PDF
export const PICTURE_MOST = 20 * 1024 * 1024; // not-policy: a photo of a phone
const SHOWN_MOST = 5_000; // not-policy: more rows than a person looks through
const FOLDERS_MOST = 20_000; // not-policy: ends the walk in a folder that is no project, such as a whole disk
const SKIPPED = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', '__pycache__', 'venv']);
const KEY_NAME = /^(?:id_.*|.*secret.*|credentials?(?:\.|$).*|passwords?(?:\.|$).*|(?:api|private|access)[-_ ]?keys?(?:\.|$).*)$/iu;

const no = <R extends string>(reason: R): No<R> => ({ ok: false, reason });
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;
const missing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(code(error) ?? '');
const keyNamed = (path: string): boolean => path.split('/').some((part) => KEY_NAME.test(part)) || SENSITIVE_PATTERNS.some((p) => p.test(path));

/** The parts of a path inside the folder, or null: no way up, no way from the root, no hidden file or folder. */
function parts(path: string): string[] | null {
  if (path === '' || path.length > 4_096 || /[\\\0]/u.test(path) || /^[a-z]:/iu.test(path)) return null; // not-policy: the longest path a system takes
  const all = path.split('/');
  return all.some((part) => part === '' || part.startsWith('.')) ? null : all;
}

/** The real place of a document. A link anywhere on the way to it is refused, also one that stays inside. */
async function place(folder: string, path: string): Promise<{ ok: true; file: string } | No<'outside' | 'gone'>> {
  const all = parts(path);
  if (!all) return no('outside');
  try {
    let parent = await realpath(folder);
    for (const part of all.slice(0, -1)) {
      parent = join(parent, part);
      const seen = await lstat(parent);
      if (seen.isSymbolicLink()) return no('outside');
      if (!seen.isDirectory()) return no('gone');
    }
    return { ok: true, file: join(parent, all.at(-1)!) };
  } catch (error) { if (missing(error)) return no('gone'); throw error; }
}

async function bytesOf(folder: string, path: string, most: number): Promise<(DocBytes & { file: string; mode: number }) | No<'gone' | 'too-large' | 'outside'>> {
  const at = await place(folder, path);
  if (!at.ok) return at;
  try {
    const before = await lstat(at.file);
    if (before.isSymbolicLink()) return no('outside');
    if (!before.isFile()) return no('gone');
    // Between the look and the opening the name could have become a link: the opening itself refuses one.
    const handle = await open(at.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const seen = await handle.stat();
      if (!seen.isFile() || seen.ino !== before.ino) return no('gone');
      if (seen.size > most) return no('too-large');
      const bytes = await handle.readFile();
      return bytes.length > most ? no('too-large') : { ok: true, path, bytes, version: hash(bytes), file: at.file, mode: seen.mode & 0o777 };
    } finally { await handle.close(); }
  } catch (error) {
    if (code(error) === 'ELOOP') return no('outside');
    if (missing(error)) return no('gone');
    throw error;
  }
}

interface IgnoreRule { readonly base: string; readonly glob: Bun.Glob; readonly basename: boolean; readonly include: boolean }

/** Read only a real, small .gitignore in this folder, never a link. Rules are scoped to the folder containing them. */
async function ignoreRules(root: string, dir: string): Promise<IgnoreRule[]> {
  const file = join(root, dir, '.gitignore');
  try {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > TEXT_MOST) return [];
      const text = await handle.readFile({ encoding: 'utf8' });
      const rules: IgnoreRule[] = [];
      for (let line of text.split(/\r?\n/u)) {
        line = line.replace(/(?<!\\) +$/u, '');
        if (!line || line.startsWith('#')) continue;
        const include = line.startsWith('!');
        if (include) line = line.slice(1);
        if (line.startsWith('\\#') || line.startsWith('\\!')) line = line.slice(1);
        const directory = line.endsWith('/');
        if (directory) line = line.slice(0, -1);
        const anchored = line.startsWith('/');
        if (anchored) line = line.slice(1);
        if (!line) continue;
        try { rules.push({ base: dir, glob: new Bun.Glob(line), basename: !anchored && !line.includes('/'), include }); } catch { /* malformed pattern */ }
      }
      return rules;
    } finally { await handle.close(); }
  } catch { return []; }
}

function ignoredDirectory(path: string, rules: readonly IgnoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.base && !path.startsWith(`${rule.base}/`)) continue;
    const relative = rule.base ? path.slice(rule.base.length + 1) : path;
    if (rule.glob.match(rule.basename ? relative.slice(relative.lastIndexOf('/') + 1) : relative)) ignored = !rule.include;
  }
  return ignored;
}

export async function listDocs(folder: string, query = ''): Promise<{ files: DocFile[]; more: boolean }> {
  const word = query.trim().toLowerCase();
  const files: DocFile[] = [], todo: { dir: string; rules: readonly IgnoreRule[] }[] = [{ dir: '', rules: [] }];
  let folders = 0;
  let root: string;
  try { root = await realpath(folder); } catch (error) { if (missing(error)) return { files, more: false }; throw error; }
  while (todo.length > 0) {
    if (!word && (files.length >= SHOWN_MOST || ++folders > FOLDERS_MOST)) return { files: sorted(files), more: true };
    const item = todo.shift()!, dir = item.dir;
    const rules = [...item.rules, ...await ignoreRules(root, dir)];
    // A vanished folder has no documents; other read errors must not masquerade as a complete search.
    const entries = await readdir(join(root, dir), { withFileTypes: true }).catch((error: unknown) => {
      if (missing(error) || !word) return [];
      throw error;
    });
    // Another checkout inside the folder is another project.
    if (dir !== '' && entries.some((e) => e.name === '.git')) continue;
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (!SKIPPED.has(entry.name) && !ignoredDirectory(path, rules)) todo.push({ dir: path, rules }); continue; }
      const kind = docKind(entry.name);
      if (!kind || !entry.isFile() || keyNamed(path) || (word && !path.toLowerCase().includes(word))) continue;
      const seen = await lstat(join(root, path)).catch(() => null);
      if (seen?.isFile()) files.push({ path, kind, bytes: seen.size, changedAt: seen.mtime.toISOString(), editable: docEditable(path) });
    }
  }
  return { files: sorted(files, !word), more: !word && files.length > SHOWN_MOST };
}
const sorted = (files: DocFile[], limited = true): DocFile[] => {
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return limited ? files.slice(0, SHOWN_MOST) : files;
};

export async function readDoc(folder: string, path: string): Promise<(DocBytes & { kind: DocKind; text?: string }) | No<DocRefusal>> {
  const kind = docKind(path);
  if (!parts(path)) return no('outside');
  if (!kind || keyNamed(path)) return no('not-a-document');
  const seen = await bytesOf(folder, path, kind === 'pdf' || kind === 'hangul' || kind === 'word' || kind === 'slides' ? BYTES_MOST : TEXT_MOST);
  if (!seen.ok) return seen;
  const found = { ok: true, path, kind, bytes: seen.bytes, version: seen.version } as const;
  if (kind === 'pdf') return found;
  if (kind === 'word' || kind === 'slides') {
    try { return { ...found, text: kind === 'word' ? await officeWordMarkdown(seen.bytes) : extractPptxBytes(seen.bytes, true) }; } catch { return no('not-a-document'); }
  }
  if (kind === 'hangul') {
    try { return { ...found, text: extractHwpxBytes(seen.bytes, true) }; } catch { return no('not-a-document'); }
  }
  // Text in another encoding would come back changed after a save.
  try { return { ...found, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(seen.bytes) }; } catch { return no('not-a-document'); }
}

const writing = new Map<string, Promise<unknown>>();
/** One write of a document at a time in this program. */
async function alone<T>(file: string, work: () => Promise<T>): Promise<T> {
  const mine = (writing.get(file) ?? Promise.resolve()).then(work, work);
  writing.set(file, mine);
  try { return await mine; } finally { if (writing.get(file) === mine) writing.delete(file); }
}

export async function writeDoc(folder: string, path: string, text: string, version: string): Promise<{ ok: true; version: string } | No<'changed' | 'outside' | 'too-large' | 'not-editable' | 'gone'>> {
  if (!parts(path)) return no('outside');
  if (!docEditable(path) || keyNamed(path)) return no('not-editable');
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > TEXT_MOST) return no('too-large');
  return alone(join(folder, path), async () => {
    const now = await bytesOf(folder, path, TEXT_MOST);
    if (!now.ok) return now;
    if (now.version !== version) return no('changed');
    const own = join(dirname(now.file), `.${randomUUID()}.tmp`);
    try {
      const handle = await open(own, 'wx', now.mode);
      try { await handle.chmod(now.mode); await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      // Another program may have saved while this one wrote its file.
      const last = await bytesOf(folder, path, TEXT_MOST);
      if (!last.ok) return last;
      if (last.version !== version) return no('changed');
      await rename(own, now.file);
      return { ok: true, version: hash(bytes) } as const;
    } finally { await rm(own, { force: true }); }
  });
}

async function addFile(folder: string, path: string, bytes: Uint8Array): Promise<{ ok: true; version: string } | No<'exists' | 'outside' | 'gone'>> {
  let at = await place(folder, path);
  if (!at.ok && at.reason === 'gone' && path.includes('/')) {
    const above = await place(folder, path.slice(0, path.lastIndexOf('/')));
    if (!above.ok) return above;
    try { await mkdir(above.file); } catch (error) { if (code(error) !== 'EEXIST') throw error; }
    at = await place(folder, path);
  }
  if (!at.ok) return at;
  const own = join(dirname(at.file), `.${randomUUID()}.tmp`);
  try {
    const handle = await open(own, 'wx');
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await link(own, at.file); // refuses a name that is taken
    return { ok: true, version: hash(bytes) };
  } catch (error) { if (code(error) === 'EEXIST') return no('exists'); throw error; } finally { await rm(own, { force: true }); }
}

const BROKEN_BACKUP = /\.broken-[0-9a-zA-Z_-]+$/u;
const isBrokenBackup = (path: string): boolean => BROKEN_BACKUP.test(path) && docEditable(path.replace(BROKEN_BACKUP, ''));

/** A new document. One that is there already is never written over; its folder is made when only that one is missing. */
export async function createDoc(folder: string, path: string, text: string): Promise<{ ok: true; version: string } | No<'exists' | 'outside' | 'too-large' | 'not-editable' | 'gone'>> {
  if (!parts(path)) return no('outside');
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > TEXT_MOST) return no('too-large');
  if ((!docEditable(path) && !isBrokenBackup(path)) || keyNamed(path)) return no('not-editable');
  return addFile(folder, path, bytes);
}

/** What the first bytes say a picture is. The name alone could hide something else. */
const isPicture = (type: string, b: Uint8Array): boolean => {
  const word = (from: number, to: number) => Buffer.from(b.subarray(from, to)).toString('latin1');
  return type === 'image/png' ? word(0, 8) === '\x89PNG\r\n\x1a\n' : type === 'image/jpeg' ? word(0, 3) === '\xff\xd8\xff'
    : type === 'image/gif' ? /^GIF8[79]a$/u.test(word(0, 6)) : word(0, 4) === 'RIFF' && word(8, 12) === 'WEBP';
};

export async function readPicture(folder: string, path: string): Promise<(DocBytes & { type: string }) | No<DocRefusal>> {
  const type = docPicture(path);
  if (!parts(path)) return no('outside');
  if (!type || keyNamed(path)) return no('not-a-document');
  const seen = await bytesOf(folder, path, PICTURE_MOST);
  if (!seen.ok) return seen;
  return isPicture(type, seen.bytes) ? { ok: true, path, bytes: seen.bytes, version: seen.version, type } : no('not-a-document');
}

/** A PDF that comes from outside, as a new document. One that is there already is never written over. */
export async function writePdf(folder: string, path: string, bytes: Uint8Array): Promise<{ ok: true; version: string } | No<'exists' | 'outside' | 'too-large' | 'not-editable' | 'gone'>> {
  const START = 1024; // not-policy: where a reader of PDFs looks for the first word
  if (!parts(path)) return no('outside');
  if (bytes.length > BYTES_MOST) return no('too-large');
  if (docKind(path) !== 'pdf' || keyNamed(path) || !Buffer.from(bytes.subarray(0, START)).includes('%PDF-')) return no('not-editable');
  return addFile(folder, path, bytes);
}

/** A new picture beside the documents. One that is there already is never written over; its folder is made when only that one is missing. */
export async function writePicture(folder: string, path: string, bytes: Uint8Array): Promise<{ ok: true; version: string } | No<'exists' | 'outside' | 'too-large' | 'not-editable' | 'gone'>> {
  const type = docPicture(path);
  if (!parts(path)) return no('outside');
  if (bytes.length > PICTURE_MOST) return no('too-large');
  if (!type || keyNamed(path) || !isPicture(type, bytes)) return no('not-editable');
  return addFile(folder, path, bytes);
}
