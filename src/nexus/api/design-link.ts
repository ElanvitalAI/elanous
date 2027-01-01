// DESIGN-WEB-LINK (CEO 12-28: «a web link with its credential, so that I can open Elanous Design in Safari on my iPhone at once»).
// A link opens the drawing boards of one design folder, and a link to every board made with «문서도 함께 보이기» also reads the documents under its
// docs/ folder; nothing else of this computer: no chat, no terminal, no other files, no owner key.
// It works only over the private network this server already answers on (a device of the tailnet, checked before this door) AND with the key of
// the link; it ends by itself, and `eln design unlink` ends it at once. Only the hash of a key is kept.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { docKind, docPicture } from '../../design/docs/doc-kinds.js';
import { picturesShownBy } from '../../design/docs/doc-pictures.js';
import { getElanousConfigDir } from '../../elanous-config-dir.js';

export const DESIGN_LINK_PATH = '/design-link/';
export const BOARDS = '/v1/design/boards', DOCS = '/v1/design/docs';
const COOKIE = 'elanous_design_link', KEY = /^edl_[A-Za-z0-9_-]{43}$/u;
const DAY = 86_400_000;
export const DESIGN_LINK_DAYS = 7, DESIGN_LINK_MOST_DAYS = 30; // not-policy: a trip's length; a longer need is a new link
/** What a hand on the drawing board does. Everything else of the boards' door (code changes, imports, checks) needs the owner. */
const DRAWING = new Set(['canvas-ops', 'canvas-ask', 'undo', 'redo', 'export-frame']);
const BODY_MOST = 4_000_000; // not-policy: a drawing with many paths

export interface DesignLink { readonly id: string; readonly hash: string; readonly folder: string; /** Set: the link opens this one instant app (app-link.ts) and no board. */ readonly app?: string; /** Absent: every board of the folder. */ readonly boards?: readonly string[]; readonly look?: boolean; /** Set only when the person asked for it, on a link for every board: the link also reads the documents under docs/. */ readonly docs?: boolean; /** A document-only link is restricted to these exact paths. */ readonly docPaths?: readonly string[]; readonly createdAt: string; readonly expiresAt: string }

const file = (dir: string): string => join(dir, 'design-links.json');
const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex');
function read(dir: string): DesignLink[] {
  try {
    const st = lstatSync(file(dir));
    if (!st.isFile() || (st.mode & 0o077) !== 0) throw new Error('the list of design links must be a private file');
    const kept = (JSON.parse(readFileSync(file(dir), 'utf8')) as { links?: unknown }).links;
    return Array.isArray(kept) ? kept.filter((l): l is DesignLink => !!l && typeof l === 'object' && /^[a-f0-9]{64}$/u.test(String((l as DesignLink).hash)) && Number.isFinite(Date.parse((l as DesignLink).expiresAt)) && typeof (l as DesignLink).folder === 'string') : [];
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
type PageGrade = 'private' | 'link';
function readGrades(dir: string): Record<string, PageGrade> {
  try {
    const raw = JSON.parse(readFileSync(file(dir), 'utf8')) as { appGrades?: Record<string, unknown> };
    return Object.fromEntries(Object.entries(raw.appGrades ?? {}).filter(([slug, grade]) => /^[a-z0-9-]+$/u.test(slug) && (grade === 'private' || grade === 'link'))) as Record<string, PageGrade>;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
}
export function appLinkGrade(app: string, dir = getElanousConfigDir()): PageGrade {
  return readGrades(dir)[app] ?? 'link';
}
function change<T>(dir: string, step: (links: DesignLink[], grades: Record<string, PageGrade>) => { readonly links: readonly DesignLink[]; readonly out: T }): T {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = `${file(dir)}.lock`;
  let hand: number;
  try { hand = openSync(lock, 'wx', 0o600); } catch { throw new Error('another command is changing the design links: try again'); }
  try {
    const grades = readGrades(dir);
    const { links, out } = step(read(dir), grades), half = `${file(dir)}.${process.pid}.tmp`;
    writeFileSync(half, JSON.stringify({ links, appGrades: grades }, null, 2), { mode: 0o600 });
    renameSync(half, file(dir));
    return out;
  } finally { closeSync(hand); unlinkSync(lock); }
}

/** The key is only in this answer. */
export function makeDesignLink(want: { readonly folder: string; readonly boards?: readonly string[]; readonly app?: string; readonly look?: boolean; /** Off unless the person says so. */ readonly docs?: boolean; readonly docPaths?: readonly string[]; readonly days?: number }, dir = getElanousConfigDir(), now = Date.now()): { readonly id: string; readonly key: string; readonly expiresAt: string } {
  if (want.docPaths !== undefined && (!Array.isArray(want.docPaths) || want.docPaths.length === 0 || !want.docPaths.every(inDocs) || new Set(want.docPaths).size !== want.docPaths.length || want.app || want.boards?.length)) throw new Error('Invalid document selection');
  const days = want.days ?? DESIGN_LINK_DAYS;
  if (!(days > 0 && days <= DESIGN_LINK_MOST_DAYS)) throw new Error(`A link lives between one and ${DESIGN_LINK_MOST_DAYS} days`);
  const key = `edl_${randomBytes(32).toString('base64url')}`, id = randomBytes(4).toString('hex'), expiresAt = new Date(now + days * DAY).toISOString();
  const link: DesignLink = { id, hash: hashOf(key), folder: want.folder, ...(want.app ? { app: want.app } : {}), ...(want.boards?.length ? { boards: [...want.boards] } : {}), ...(want.look ? { look: true } : {}), ...((want.docs || want.docPaths) && !want.app && !want.boards?.length ? { docs: true } : {}), ...(want.docPaths ? { docPaths: [...want.docPaths] } : {}), createdAt: new Date(now).toISOString(), expiresAt };
  return change(dir, (links, grades) => {
    if (want.app && grades[want.app] === 'private') throw new Error('app links are closed');
    return { links: [...links.filter((l) => Date.parse(l.expiresAt) > now), link], out: { id, key, expiresAt } };
  });
}
export const listDesignLinks = (dir = getElanousConfigDir(), now = Date.now()): readonly Omit<DesignLink, 'hash'>[] => read(dir).filter((l) => Date.parse(l.expiresAt) > now).map(({ hash: _hash, ...rest }) => rest);
export const endDesignLink = (id: string, dir = getElanousConfigDir()): boolean => change(dir, (links) => ({ links: links.filter((l) => l.id !== id), out: links.some((l) => l.id === id) }));

/** Compare and set under the same lock used by link creation; narrowing revokes in the same atomic write. */
export function changeAppLinkGrade(app: string, expected: PageGrade, next: PageGrade, dir = getElanousConfigDir()): boolean {
  if (!/^[a-z0-9-]+$/u.test(app)) throw new Error('invalid app');
  return change(dir, (links, grades) => {
    if ((grades[app] ?? 'link') !== expected) return { links, out: false };
    grades[app] = next;
    return { links: next === 'private' ? links.filter(link => link.app !== app) : links, out: true };
  });
}

/** End all links for one app in a single locked update, without touching design or other app links. */
export function endAllAppLinks(app: string, dir = getElanousConfigDir()): number {
  if (!app) throw new Error('an app is required');
  return change(dir, links => ({
    links: links.filter(link => link.app !== app),
    out: links.filter(link => link.app === app).length,
  }));
}

export function openedBy(key: string | undefined, dir = getElanousConfigDir(), now = Date.now()): DesignLink | null {
  if (!key || !KEY.test(key)) return null;
  const hash = Buffer.from(hashOf(key));
  try { return read(dir).find((l) => timingSafeEqual(Buffer.from(l.hash), hash) && Date.parse(l.expiresAt) > now) ?? null; } catch { return null; }
}

/** Over the private network a device of the tailnet has its name from Tailscale; a request from the open internet (Funnel), a relay or another host name has not. */
export function cameOverPrivateNetwork(req: Request, peer: string | undefined): boolean {
  if (!peer || !/^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/u.test(peer)) return false;
  const host = new URL(req.url).hostname;
  return host.endsWith('.ts.net') ? !!req.headers.get('tailscale-user-login') : host === 'localhost' || host === '127.0.0.1';
}

export const said = (status: number, reason: string): Response => new Response(JSON.stringify({ ok: false, reason }), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
export const ended = (): Response => new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Elanous Design</title><p style="font:17px -apple-system,sans-serif;padding:40px 24px">이 링크는 끝났습니다. 새 링크를 받아 주세요.</p><p lang="en" style="font:17px -apple-system,sans-serif;padding:0 24px">This link has ended; please ask for a new one.</p>',
  { status: 410, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });

export interface DesignLinkDoor {
  /** A device of the private network, already checked by the server (or this computer itself). */
  readonly trusted: boolean;
  readonly boards: (req: Request, pathname: string, folder: string) => Promise<Response> | Response;
  /** The documents door of one folder; without it a link reads no document. */
  readonly docs?: (req: Request, folder: string) => Promise<Response> | Response;
  readonly dir?: string;
}

const keyOf = (req: Request): string | undefined => new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`, 'u').exec(req.headers.get('cookie') ?? '')?.[1];

/** The documents under docs/ of the link's own folder, to read and nothing else. */
async function documents(req: Request, url: URL, door: DesignLinkDoor): Promise<Response | undefined> {
  const key = keyOf(req);
  if (!key || req.headers.has('authorization')) return undefined;
  const link = door.trusted ? openedBy(key, door.dir) : null;
  return !link || link.app ? undefined : documentsOf(req, url, link, door.docs);
}

/** `edit`: this door also changes documents. No link says it; only the outside door of a headquarters, after the owner's finger. */
type Opened = Pick<DesignLink, 'folder' | 'boards' | 'look' | 'docs' | 'docPaths'> & { readonly edit?: boolean };
/** Under docs/, written plainly: no step up, no other writing of it. */
const inDocs = (path: unknown): path is string => typeof path === 'string' && path.startsWith('docs/') && !path.includes('\\') && !path.split('/').some((part) => part === '' || part === '.' || part === '..');
/** What an editing page asks, word for word: each line is a method, the names in the address, and what `action` may be there. */
const EDITING: readonly { readonly method: string; readonly names: readonly string[]; readonly actions?: readonly string[] }[] = [
  { method: 'GET', names: ['find'] }, { method: 'GET', names: ['action', 'words'], actions: ['search'] }, { method: 'GET', names: ['action', 'path', 'version'], actions: ['history', 'version'] },
  { method: 'POST', names: ['action'], actions: ['new', 'versions'] }, { method: 'POST', names: ['action', 'path'], actions: ['restore'] }, { method: 'POST', names: ['path'] }, { method: 'PUT', names: ['path'] },
];
function isEditing(method: string, asked: URLSearchParams): boolean {
  const action = asked.get('action'), path = asked.get('path');
  return EDITING.some((one) => one.method === method && [...asked.keys()].every((name) => one.names.includes(name)) && new Set(asked.keys()).size === [...asked.keys()].length
    && (one.actions ? action !== null && one.actions.includes(action) : action === null) && (one.names.includes('path') ? inDocs(path) : path === null));
}
/** A change of the documents, or a question an editing page asks beside reading. Undefined: it is only reading, and goes the way of every link. */
async function editingOf(req: Request, url: URL, link: Opened, docs: NonNullable<DesignLinkDoor['docs']>): Promise<Response | undefined> {
  const asked = url.searchParams;
  if (req.method === 'GET' && !asked.has('action') && !asked.has('find')) return undefined;
  if (!isEditing(req.method, asked)) return said(403, 'not-in-this-link');
  if (req.method === 'GET') {
    const answer = await docs(new Request(url), link.folder);
    if (!answer.ok || asked.get('action') !== 'search') return answer;
    const { hits, ...rest } = await answer.json() as { hits?: readonly { path?: unknown }[] };
    return Response.json({ ...rest, hits: (hits ?? []).filter((hit) => inDocs(hit.path)) }, { headers: { 'cache-control': 'no-store' } });
  }
  const type = req.headers.get('content-type')?.toLowerCase() ?? '', picture = req.method === 'PUT' && type.startsWith('image/');
  if (!picture && !type.startsWith('application/json')) return said(415, 'json-only');
  const body = await req.arrayBuffer();
  if (body.byteLength > BODY_MOST) return said(413, 'too-large');
  if (asked.get('action') === 'versions') {
    let paths: unknown;
    try { paths = (JSON.parse(new TextDecoder().decode(body)) as { paths?: unknown } | null)?.paths; } catch { return said(400, 'invalid-json'); }
    if (!Array.isArray(paths) || !paths.every(inDocs)) return said(403, 'not-in-this-link');
  }
  return docs(new Request(url, { method: req.method, headers: { 'content-type': type }, body }), link.folder);
}
/** A picture that one of the chosen documents shows, as they are now. Everything else beside them stays shut, also a picture in the same folder. */
async function shownIn(chosen: readonly string[], picture: string, folder: string, docs: NonNullable<DesignLinkDoor['docs']>): Promise<boolean> {
  if (docPicture(picture) === null) return false;
  for (const path of chosen) {
    if (docKind(path) !== 'markdown') continue;
    const answer = await docs(new Request(`http://localhost${DOCS}?path=${encodeURIComponent(path)}`), folder);
    const { text } = answer.ok ? await answer.json() as { text?: unknown } : {};
    if (typeof text === 'string' && picturesShownBy(path, text).includes(picture)) return true;
  }
  return false;
}
/** What an opened link reads of its folder's documents. The outside door of a headquarters (src/hq-door) asks the same. */
export async function documentsOf(req: Request, url: URL, link: Opened, docs: DesignLinkDoor['docs']): Promise<Response> {
  const site = req.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return said(403, 'other-site');
  if (!link.docs || !docs) return said(403, 'not-in-this-link');
  if (req.method !== 'GET' && (!link.edit || link.docPaths !== undefined)) return said(400, 'not-editable');
  url.searchParams.delete('space'); url.searchParams.delete('project'); // the app may name its own; a link knows only its folder
  const editing = link.edit && link.docPaths === undefined ? await editingOf(req, url, link, docs) : undefined;
  if (editing && !url.searchParams.has('find')) return editing;
  if (new Set(url.searchParams.keys()).size !== [...url.searchParams.keys()].length || [...url.searchParams.keys()].some((name) => name !== 'path' && name !== 'raw' && !(link.edit && link.docPaths === undefined && name === 'find'))) return said(403, 'not-in-this-link');
  const path = url.searchParams.get('path');
  if (path !== null && !inDocs(path)) return said(400, 'outside');
  if (path !== null && link.docPaths !== undefined && !link.docPaths.includes(path) && !(await shownIn(link.docPaths, path, link.folder, docs))) return said(403, 'not-in-this-link');
  const answer = editing ?? await docs(new Request(url), link.folder);
  if (path !== null || !answer.ok) return answer;
  const { folder: _where, files, ...list } = await answer.json() as { folder?: unknown; files?: readonly { path: string }[]; more?: boolean };
  if (link.docPaths !== undefined && (!Array.isArray(files) || list.more === true)) return said(503, 'document-list-incomplete');
  return new Response(JSON.stringify({ ...list, folder: '', files: (files ?? []).filter((f) => f.path.startsWith('docs/') && (link.docPaths === undefined || link.docPaths.includes(f.path))).map((f) => (link.edit && link.docPaths === undefined ? f : { ...f, editable: false })), ...(link.edit && link.docPaths === undefined ? { edit: true } : {}) }),
    { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

/** undefined: this request has nothing to do with a design link and goes on to the other doors. */
export async function designLinkDoor(req: Request, door: DesignLinkDoor): Promise<Response | undefined> {
  const url = new URL(req.url), { pathname } = url;
  if (pathname.startsWith(DESIGN_LINK_PATH)) {
    if (!door.trusted) return said(404, 'not-found');
    if (req.method !== 'GET') return said(405, 'method-not-allowed');
    const key = pathname.slice(DESIGN_LINK_PATH.length).replace(/\/$/u, ''), link = openedBy(key, door.dir);
    if (!link || link.app) return ended();
    const to = link.boards?.length === 1 ? `/app/design/link/?board=${encodeURIComponent(link.boards[0]!)}` : '/app/design/link/';
    const left = Math.max(1, Math.floor((Date.parse(link.expiresAt) - Date.now()) / 1000));
    const headers = new Headers({ location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    const secure = req.headers.get('x-forwarded-proto') === 'https' || url.protocol === 'https:' ? '; Secure' : '';
    for (const path of link.docs ? [BOARDS, DOCS] : [BOARDS]) headers.append('set-cookie', `${COOKIE}=${key}; Path=${path}; Max-Age=${left}; HttpOnly; SameSite=Strict${secure}`);
    return new Response(null, { status: 303, headers });
  }
  if (pathname === DOCS) return documents(req, url, door);
  if (pathname !== BOARDS && !pathname.startsWith(`${BOARDS}/`)) return undefined;
  const key = keyOf(req);
  if (!key || req.headers.has('authorization')) return undefined; // the owner's own key says more than a link
  const link = door.trusted ? openedBy(key, door.dir) : null;
  return !link || link.app ? undefined : boardsOf(req, url, link, door.boards);
}

/** What an opened link does with its folder's drawing boards. The outside door of a headquarters (src/hq-door) asks the same. */
export async function boardsOf(req: Request, url: URL, link: Opened, boards: DesignLinkDoor['boards']): Promise<Response> {
  if (link.docPaths !== undefined) return url.pathname === BOARDS && req.method === 'GET' && !url.search ? Response.json({ ok: true, boards: [] }, { headers: { 'cache-control': 'no-store' } }) : said(403, 'not-in-this-link');
  const { pathname } = url;
  // The page of this very address only: another site cannot use the cookie of the person's browser.
  const site = req.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return said(403, 'other-site');
  if ([...url.searchParams.keys()].some((name) => !['since', 'asset', 'themes', 'space'].includes(name))) return said(403, 'not-in-this-link');
  url.searchParams.delete('space'); // a browser that once used the app names its space; a link knows only its folder
  const id = pathname === BOARDS ? null : decodeURIComponent(pathname.slice(BOARDS.length + 1));
  if (id !== null && (id.includes('/') || (link.boards && !link.boards.includes(id)))) return said(403, 'not-in-this-link');
  if (req.method === 'POST') {
    if (link.look || id === null) return said(403, 'look-only');
    if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return said(415, 'json-only');
    const text = await req.text();
    if (text.length > BODY_MOST) return said(413, 'too-large');
    let action: unknown;
    try { action = (JSON.parse(text) as { action?: unknown } | null)?.action; } catch { return said(400, 'invalid-json'); }
    if (typeof action !== 'string' || !DRAWING.has(action)) return said(403, 'not-in-this-link');
    return boards(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text }), pathname, link.folder);
  }
  if (req.method !== 'GET') return said(403, 'look-only');
  const answer = await boards(new Request(url), pathname, link.folder);
  if (id !== null || url.searchParams.has('themes') || !answer.ok) return answer;
  // The titles, not where on this computer the folder is.
  const { repoRoot: _where, ...list } = await answer.json() as { repoRoot?: unknown; boards?: readonly { id: string }[] };
  return new Response(JSON.stringify({ ...list, boards: (list.boards ?? []).filter((b) => !link.boards || link.boards.includes(b.id)) }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
