// WORK-PARTS — one made thing = one folder: `<root>/works/<id>/` with index.html, work.json and, when it has a part, parts.json.
// The chat card, the design screen and the published page all open the same id. The folder is made the first time the person changes,
// adds to or publishes a page from an answer; the same page gives the same id, so pressing twice makes one.
// Beside it, `<root>/works-data/<id>/` keeps what must never travel with the folder: visitors' entries and the older versions.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkInbox } from './inbox.js';
import { readParts, type Part, type PartsFile } from './parts.js';

export interface WorkMeta { readonly schema: 'elanous-work@1'; readonly id: string; readonly title: string; readonly entry: 'index.html'; readonly theme?: { readonly look: string }; readonly closed?: boolean; readonly createdAt: string; readonly updatedAt: string }
export interface Work { readonly meta: WorkMeta; readonly parts: readonly Part[] }
export type PartsAnswer = { readonly ok: true; readonly work: Work } | { readonly ok: false; readonly problems: readonly string[] };

export const WORK_ID = /^w-[a-z0-9]{12}$/;
export const MAX_PAGE_BYTES = 12 * 1024 * 1024; // not-policy: largest index.html the page format takes
const KEEP_VERSIONS = 30;
const FILES = ['index.html', 'work.json', 'parts.json'] as const;

const works = (root: string): string => join(root, 'works');
const folder = (root: string, id: string): string => { if (!WORK_ID.test(id)) throw new Error('work-id'); return join(works(root), id); };
const data = (root: string, id: string): string => { if (!WORK_ID.test(id)) throw new Error('work-id'); return join(root, 'works-data', id); };

/** Written whole or not at all. */
function put(path: string, text: string): void { const tmp = `${path}.${process.pid}.part`; writeFileSync(tmp, text); renameSync(tmp, path); }
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

export function isWholePage(html: string): boolean {
  return html.length <= MAX_PAGE_BYTES && /^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype html|<html[\s>])/i.test(html) && /<\/html\s*>\s*$/i.test(html);
}

/** The folder of this page. The same page again opens the folder it already has, as it is now. */
export function workOfPage(root: string, html: string, title?: string, now = new Date()): Work {
  if (!isWholePage(html)) throw new Error('not-a-whole-page');
  const id = `w-${createHash('sha256').update(html).digest('hex').slice(0, 12)}`;
  const at = folder(root, id);
  if (!existsSync(join(at, 'work.json'))) {
    mkdirSync(at, { recursive: true });
    const found = title?.trim() || /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim();
    const look = /<html\b[^>]*\bdata-kit\s*=\s*["']?([a-z][a-z0-9-]{0,39})/i.exec(html)?.[1];
    put(join(at, 'index.html'), html);
    put(join(at, 'work.json'), json({ schema: 'elanous-work@1', id, title: (found || 'page').slice(0, 80), entry: 'index.html', ...(look ? { theme: { look } } : {}), createdAt: now.toISOString(), updatedAt: now.toISOString() } satisfies WorkMeta));
  }
  return readWork(root, id)!;
}

export function readWork(root: string, id: string): Work | null {
  if (!WORK_ID.test(id)) return null;
  try {
    const at = folder(root, id);
    const meta = JSON.parse(readFileSync(join(at, 'work.json'), 'utf8')) as WorkMeta;
    if (meta.schema !== 'elanous-work@1' || meta.id !== id) return null;
    if (!existsSync(join(at, 'parts.json'))) return { meta, parts: [] };
    const parts = readParts(JSON.parse(readFileSync(join(at, 'parts.json'), 'utf8')));
    return { meta, parts: parts.ok ? parts.file.parts : [] };
  } catch { return null; }
}

export function readPage(root: string, id: string): string { return readFileSync(join(folder(root, id), 'index.html'), 'utf8'); }

export function listWorks(root: string): Work[] {
  if (!existsSync(works(root))) return [];
  return readdirSync(works(root)).map((id) => readWork(root, id)).filter((w): w is Work => w !== null).sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt));
}

/** The state before a change, so the change can be taken back. Entries are not part of a version. */
function keepVersion(root: string, id: string): void {
  const at = join(data(root, id), 'versions');
  mkdirSync(at, { recursive: true, mode: 0o700 });
  const have = versions(root, id);
  const next = join(at, String((have.at(-1) ?? 0) + 1).padStart(6, '0'));
  const tmp = `${next}.part`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp);
  for (const f of FILES) if (existsSync(join(folder(root, id), f))) cpSync(join(folder(root, id), f), join(tmp, f));
  renameSync(tmp, next);
  for (const old of have.slice(0, Math.max(0, have.length + 1 - KEEP_VERSIONS))) rmSync(join(at, String(old).padStart(6, '0')), { recursive: true, force: true });
}

export function versions(root: string, id: string): number[] {
  const at = join(data(root, id), 'versions');
  return existsSync(at) ? readdirSync(at).filter((n) => /^\d{6}$/.test(n)).map(Number).sort((a, b) => a - b) : [];
}

/** A new page and/or parts for this work; the old state is kept first. */
export function saveWork(root: string, id: string, change: { readonly html?: string; readonly parts?: PartsFile; readonly title?: string }, now = new Date()): Work {
  const work = readWork(root, id);
  if (!work) throw new Error('no-such-work');
  if (change.html !== undefined && !isWholePage(change.html)) throw new Error('not-a-whole-page');
  const at = folder(root, id);
  keepVersion(root, id);
  // parts first: a page that shows a part whose rules are not there yet would take nothing
  if (change.parts) put(join(at, 'parts.json'), json(change.parts));
  if (change.html !== undefined) put(join(at, 'index.html'), change.html);
  put(join(at, 'work.json'), json({ ...work.meta, ...(change.title?.trim() ? { title: change.title.trim().slice(0, 80) } : {}), updatedAt: now.toISOString() }));
  return readWork(root, id)!;
}

/** One step back: the page and its parts as they were before the last change. What visitors sent stays. */
export function stepBack(root: string, id: string): Work | null {
  const last = versions(root, id).at(-1);
  if (last === undefined || !readWork(root, id)) return null;
  const from = join(data(root, id), 'versions', String(last).padStart(6, '0'));
  const at = folder(root, id);
  for (const f of ['parts.json', 'index.html', 'work.json'] as const) {
    if (existsSync(join(from, f))) put(join(at, f), readFileSync(join(from, f), 'utf8'));
    else if (f === 'parts.json') rmSync(join(at, f), { force: true });
  }
  rmSync(from, { recursive: true, force: true });
  return readWork(root, id);
}

/** Where a part stands in the page: `<section data-part="…">`. The model never places it. */
export async function placePart(html: string, part: string, title: string): Promise<string> {
  if (new RegExp(`data-part\\s*=\\s*["']${part}["']`, 'i').test(html)) return html;
  const place = `<section data-part="${part}" id="${part}" aria-label="${title.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}"></section>`;
  let done = false;
  const once = (selector: string, how: (el: HTMLRewriterTypes.Element) => void): Promise<string> => new HTMLRewriter()
    .on(selector, { element(el) { if (!done) { done = true; how(el); } } }).transform(new Response(html)).text();
  // the page kit's own ask form is a picture of a form: the part takes its place
  for (const [selector, how] of [
    ['section.ask form[data-form]', (el: HTMLRewriterTypes.Element) => { el.replace(place, { html: true }); }],
    ['footer', (el: HTMLRewriterTypes.Element) => { el.before(place, { html: true }); }],
  ] as const) { const out = await once(selector, how); if (done) return out; }
  const end = html.search(/<\/body\s*>/i);
  const cut = end < 0 ? html.search(/<\/html\s*>\s*$/i) : end;
  return html.slice(0, cut) + place + html.slice(cut);
}

/** Puts one part into the page. A part of the same kind that is already there is changed and keeps its id, so its entries stay with it. */
export async function putPart(root: string, id: string, wanted: Record<string, unknown>): Promise<PartsAnswer> {
  const work = readWork(root, id);
  if (!work) return { ok: false, problems: ['There is no such page.'] };
  const old = work.parts.find((p) => p.kind === wanted.kind);
  const partId = old?.id ?? `p-${createHash('sha256').update(`${id}:${String(wanted.kind)}`).digest('hex').slice(0, 6)}`;
  const part = { ...wanted, id: partId } as unknown as Part;
  const read = readParts({ schema: 'elanous-parts@1', parts: old ? work.parts.map((p) => (p.id === partId ? part : p)) : [...work.parts, part] });
  if (!read.ok) return { ok: false, problems: read.problems };
  return { ok: true, work: saveWork(root, id, { parts: read.file, html: await placePart(readPage(root, id), partId, part.title) }) };
}

/** Closes or opens a published page while keeping all visitor entries intact. */
export function setWorkClosed(root: string, id: string, closed: boolean, now = new Date()): Work | null {
  const work = readWork(root, id);
  if (!work) return null;
  withInbox(root, id, (i) => i.setClosed(closed));
  put(join(folder(root, id), 'work.json'), json({ ...work.meta, closed, updatedAt: now.toISOString() }));
  return readWork(root, id)!;
}

/** Runs one job on the entries of a work, and closes the file again (Windows cannot move an open one). */
export function withInbox<T>(root: string, id: string, job: (inbox: WorkInbox) => T): T {
  const inbox = new WorkInbox(join(data(root, id), 'inbox.sqlite'));
  try { return job(inbox); } finally { inbox.close(); }
}
