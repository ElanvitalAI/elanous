// DESKTOP-UTILITIES-MENU · Notes — the desktop's Notes utility reads and writes Markdown notes in a folder the person
// picked (their Obsidian vault, or any plain folder of .md files). No git, no Obsidian app, no index: the folder is the
// truth.
//   GET  /v1/desktop/notes?folder=<abs>[&q=<text>]       notes (newest first) · with q: name or body matches + one snippet
//   GET  /v1/desktop/notes/read?folder=<abs>&path=<rel>  one note's text and mtime
//   PUT  /v1/desktop/notes/file  { folder, path, text, create?, baseMtimeMs? }
//        create → refuses an existing file (409) · edit → refuses a note changed since baseMtimeMs (409)
// DESKTOP-NOTE-MARKDOWN-PREVIEW (대표 12-04 17:41 «obsidian note 보기 기능은 왜 렌더링이 안 되나?») — the rendered note view
// (/app/note-view · the desktop Files preview · the Notes utility) follows a note's links with two read-only GETs:
//   GET  /v1/desktop/notes/resolve?folder=<abs>&from=<note rel>&target=<[[target]]>  → { path } of the linked note
//   GET  /v1/desktop/notes/asset?folder=<abs>&from=<note rel>&ref=<picture>         → the picture's bytes
//        Obsidian's rule: the note's own folder, then the folder's top, then the first file of that name anywhere.
// Owner only (the caller passes authorize). Paths stay inside the folder (symlinks resolved); only .md / .markdown is read
// or written, only the registry's picture extensions are served.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseDesktopUtilities, type NotesLimits } from '../../maturity/desktop-utilities.js';

export const DESKTOP_NOTES_PATH = '/v1/desktop/notes';
const REGISTRY = fileURLToPath(new URL('../../../graphs/policies/desktop-utilities.yaml', import.meta.url));

/** The Notes numbers live in the utility registry (graphs/policies/desktop-utilities.yaml `notes:`). Read per request. */
export function loadNotesLimits(path = REGISTRY): NotesLimits {
  return parseDesktopUtilities(parseYaml(readFileSync(path, 'utf8'))).notes;
}
const SKIP_DIRS = new Set(['node_modules']);
const MARKDOWN_EXT = /\.(md|markdown)$/i;

export interface DesktopNotesDeps {
  readonly authorize: (req: Request) => boolean;
  readonly limits?: () => NotesLimits;
}

export interface NoteRow { readonly path: string; readonly title: string; readonly mtimeMs: number; readonly size: number }
export interface NoteMatch extends NoteRow { readonly snippet: string; readonly line: number }

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** The picked folder, as a real absolute directory — or why not. */
async function folderOf(raw: string | null): Promise<{ ok: true; root: string } | { ok: false; status: number; error: string }> {
  if (!raw || !isAbsolute(raw)) return { ok: false, status: 400, error: 'folder-must-be-absolute' };
  try {
    const root = await realpath(raw);
    if (!(await stat(root)).isDirectory()) return { ok: false, status: 404, error: 'folder-not-a-directory' };
    return { ok: true, root };
  } catch {
    return { ok: false, status: 404, error: 'folder-not-found' };
  }
}

/** A note path inside the folder: relative, .md, no climbing out (checked again after symlinks resolve). */
function notePath(root: string, rel: unknown): string | null {
  if (typeof rel !== 'string' || rel.trim() === '' || isAbsolute(rel) || !MARKDOWN_EXT.test(rel)) return null;
  const abs = resolve(root, rel);
  const back = relative(root, abs);
  return back === '' || back.startsWith('..') || isAbsolute(back) ? null : abs;
}

/** The nearest existing ancestor of `abs` (itself when it exists), symlinks resolved, is the folder or inside it. */
async function insideAfterLinks(root: string, abs: string): Promise<boolean> {
  let probe = abs;
  while (!existsSync(probe)) {
    const up = dirname(probe);
    if (up === probe) return false;
    probe = up;
  }
  try {
    const real = await realpath(probe);
    return real === root || real.startsWith(root + sep);
  } catch {
    return false;
  }
}

const titleOf = (rel: string): string => rel.split(/[\\/]/).pop()!.replace(MARKDOWN_EXT, '');
const toPosix = (rel: string): string => rel.split(sep).join('/');

export async function listNotes(root: string, limits: NotesLimits): Promise<{ notes: NoteRow[]; truncated: boolean }> {
  const notes: NoteRow[] = [];
  const stack = [root];
  while (stack.length > 0 && notes.length < limits.listMax) {
    const dir = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      // Hidden entries (.obsidian, .git, .DS_Store …) are the tools' own, not notes.
      if (entry.name.startsWith('.')) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) stack.push(abs); continue; }
      if (!entry.isFile() || !MARKDOWN_EXT.test(entry.name)) continue;
      try {
        const s = await stat(abs);
        const rel = toPosix(relative(root, abs));
        notes.push({ path: rel, title: titleOf(rel), mtimeMs: s.mtimeMs, size: s.size });
      } catch { /* vanished between readdir and stat */ }
      if (notes.length >= limits.listMax) break;
    }
  }
  notes.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
  return { notes, truncated: notes.length >= limits.listMax };
}

/** Name matches first, then body matches (one snippet each). Case-insensitive plain text — no patterns. */
export async function searchNotes(root: string, notes: readonly NoteRow[], query: string, limits: NotesLimits): Promise<NoteMatch[]> {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [];
  const out: NoteMatch[] = [];
  for (const note of notes) if (note.path.toLocaleLowerCase().includes(q)) out.push({ ...note, snippet: '', line: 0 });
  let budget = limits.searchTotalBytesMax;
  for (const note of notes) {
    if (out.length >= limits.resultsMax || budget <= 0) break;
    if (note.size > limits.searchFileBytesMax || out.some((m) => m.path === note.path)) continue;
    budget -= note.size;
    let body: string;
    try { body = await readFile(join(root, note.path), 'utf8'); } catch { continue; }
    const lines = body.split(/\r?\n/);
    const index = lines.findIndex((line) => line.toLocaleLowerCase().includes(q));
    if (index >= 0) out.push({ ...note, snippet: lines[index]!.trim().slice(0, 200), line: index + 1 });
  }
  return out.slice(0, limits.resultsMax);
}

export async function handleDesktopNotes(req: Request, deps: DesktopNotesDeps): Promise<Response> {
  if (!deps.authorize(req)) return json({ error: 'unauthorized' }, 401);
  let limits: NotesLimits;
  try { limits = (deps.limits ?? loadNotesLimits)(); } catch (error) {
    return json({ error: 'policy-unreadable', reason: error instanceof Error ? error.message : String(error) }, 500);
  }
  const url = new URL(req.url);
  const sub = url.pathname.slice(DESKTOP_NOTES_PATH.length).replace(/\/+$/, '');
  if (req.method === 'GET' && (sub === '' || sub === '/read')) {
    const folder = await folderOf(url.searchParams.get('folder'));
    if (!folder.ok) return json({ error: folder.error }, folder.status);
    if (sub === '/read') {
      const abs = notePath(folder.root, url.searchParams.get('path'));
      if (!abs || !(await insideAfterLinks(folder.root, abs))) return json({ error: 'invalid-path' }, 400);
      try {
        const [text, s] = await Promise.all([readFile(abs, 'utf8'), stat(abs)]);
        return json({ path: toPosix(relative(folder.root, abs)), text, mtimeMs: s.mtimeMs });
      } catch {
        return json({ error: 'note-not-found' }, 404);
      }
    }
    const { notes, truncated } = await listNotes(folder.root, limits);
    const q = url.searchParams.get('q') ?? '';
    if (q.trim()) return json({ folder: folder.root, query: q, matches: await searchNotes(folder.root, notes, q, limits), total: notes.length, truncated });
    return json({ folder: folder.root, notes: notes.slice(0, limits.resultsMax), total: notes.length, truncated });
  }
  if (req.method === 'GET' && (sub === '/resolve' || sub === '/asset')) {
    const folder = await folderOf(url.searchParams.get('folder'));
    if (!folder.ok) return json({ error: folder.error }, folder.status);
    const from = url.searchParams.get('from') ?? '';
    if (sub === '/resolve') {
      const found = await resolveInFolder(folder.root, from, url.searchParams.get('target') ?? '', 'note', limits);
      return found ? json({ path: toPosix(relative(folder.root, found)) }) : json({ error: 'note-not-found' }, 404);
    }
    const found = await resolveInFolder(folder.root, from, url.searchParams.get('ref') ?? '', 'asset', limits);
    if (!found) return json({ error: 'asset-not-found' }, 404);
    const s = await stat(found);
    if (s.size > limits.assetBytesMax) return json({ error: 'asset-too-big' }, 413);
    return new Response(await readFile(found), { headers: {
      'content-type': ASSET_MIME[extOf(found)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      // A picture, never a page: an SVG opened on its own runs nothing.
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    } });
  }
  if (req.method === 'PUT' && sub === '/file') {
    let body: Record<string, unknown>;
    try { body = await req.json() as Record<string, unknown>; } catch { return json({ error: 'invalid-json' }, 400); }
    const folder = await folderOf(typeof body.folder === 'string' ? body.folder : null);
    if (!folder.ok) return json({ error: folder.error }, folder.status);
    const abs = notePath(folder.root, body.path);
    if (!abs) return json({ error: 'invalid-path', reason: 'a relative path ending in .md inside the folder' }, 400);
    if (typeof body.text !== 'string' || Buffer.byteLength(body.text, 'utf8') > limits.noteBytesMax) return json({ error: 'invalid-text' }, 400);
    // Checked before any directory is made: a link inside the folder must not lead a new sub-folder outside it.
    if (!(await insideAfterLinks(folder.root, abs))) return json({ error: 'invalid-path' }, 400);
    await mkdir(dirname(abs), { recursive: true });
    const exists = existsSync(abs);
    if (body.create === true && exists) return json({ error: 'note-exists' }, 409);
    if (body.create !== true) {
      if (!exists) return json({ error: 'note-not-found' }, 404);
      if (typeof body.baseMtimeMs === 'number' && (await stat(abs)).mtimeMs !== body.baseMtimeMs) return json({ error: 'note-changed' }, 409);
    }
    await writeFile(abs, body.text, { encoding: 'utf8', flag: body.create === true ? 'wx' : 'w' });
    const s = await stat(abs);
    return json({ path: toPosix(relative(folder.root, abs)), mtimeMs: s.mtimeMs, created: body.create === true });
  }
  return json({ error: 'method-not-allowed' }, 405);
}

const ASSET_MIME: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', avif: 'image/avif',
};
const extOf = (path: string): string => (/\.([^./\\]+)$/.exec(path)?.[1] ?? '').toLowerCase();

/**
 * DESKTOP-NOTE-MARKDOWN-PREVIEW — where a link of the note `from` leads, inside the folder (Obsidian's order): the note's
 * own folder, then the folder's top, then the first file of that name anywhere (shortest path wins · the walk stops at
 * list_max files). `note` links are Markdown notes («Plan» means «Plan.md»); `asset` links are the registry's pictures.
 * Null when nothing fits — never a path outside the folder.
 */
export async function resolveInFolder(root: string, from: string, target: string, kind: 'note' | 'asset', limits: NotesLimits): Promise<string | null> {
  let clean = target.replace(/\\/g, '/').replace(/\|.*$/, '').trim();
  if (kind === 'note') clean = clean.replace(/[#^].*$/, '').trim();
  try { clean = decodeURIComponent(clean); } catch { /* keep it as written */ }
  clean = clean.replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || isAbsolute(clean) || /^[a-z][a-z0-9+.-]*:/i.test(clean)) return null;
  const fits = (name: string): boolean => (kind === 'note' ? MARKDOWN_EXT.test(name) : limits.assetExtensions.includes(extOf(name)));
  const names = kind === 'note' && !MARKDOWN_EXT.test(clean) ? [`${clean}.md`, `${clean}.markdown`] : [clean];
  const fromDir = dirname(from.replace(/\\/g, '/'));
  const tryAt = async (rel: string): Promise<string | null> => {
    if (!fits(rel)) return null;
    const abs = resolve(root, rel);
    const back = relative(root, abs);
    if (back === '' || back.startsWith('..') || isAbsolute(back)) return null;
    if (!(await insideAfterLinks(root, abs))) return null;
    try { return (await stat(abs)).isFile() ? abs : null; } catch { return null; }
  };
  for (const name of names) {
    for (const rel of [fromDir === '.' || fromDir === '' ? name : `${fromDir}/${name}`, name]) {
      const hit = await tryAt(rel);
      if (hit) return hit;
    }
  }
  // By name anywhere: only the last part of the link counts («![[pics/a.png]]» still finds «assets/pics/a.png» by «a.png»).
  const wanted = new Set(names.map((name) => name.split('/').pop()!.toLocaleLowerCase()));
  const stack = [root];
  let seen = 0;
  let best: string | null = null;
  while (stack.length > 0 && seen < limits.listMax) {
    const dir = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) stack.push(abs); continue; }
      seen += 1;
      if (!entry.isFile() || !wanted.has(entry.name.toLocaleLowerCase()) || !fits(entry.name)) continue;
      if (!best || abs.length < best.length) best = abs;
    }
  }
  return best && (await insideAfterLinks(root, best)) ? best : null;
}
