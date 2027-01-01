/**
 * DESIGN-EMBEDS — the service's side of a document on a board: a document that comes from outside becomes a real file of the project, and the
 * picture on the board is made again when that file or the size of its place changed. Files are read and written only through the door of the
 * project documents (doc-files.ts): nothing outside the folder, no «..», no link, no file named like a key.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { debug } from '../../debug/log.js';
import type { CanvasOp, NewLayer } from '../canvas-ops.js';
import { writeFileAtomic } from '../design-history.js';
import type { DesignBoard, DesignLayer } from '../design-model.js';
import { createDoc, readDoc, readPicture, writePdf } from '../docs/doc-files.js';
import { docKind } from '../docs/doc-kinds.js';
import { updateReview } from '../docs/doc-review.js';
import { EMBED_FOLDER, embedData, embedName, embedOf, isEmbedKind, sourcePathOf, embedPageOf, type EmbedKind, type EmbedRef } from './embed-ref.js';
import { markdownStill, picturesOf, type StillPicture } from './markdown-still.js';
import { pdfStill } from './pdf-still.js';

export class EmbedRefused extends Error {}
const refuse = (why: string): never => { throw new EmbedRefused(why); };
const MOST: Readonly<Record<EmbedKind, number>> = { markdown: 1024 * 1024, pdf: 50 * 1024 * 1024 }; // not-policy: as in doc-files.ts
const ENDING: Readonly<Record<EmbedKind, string>> = { markdown: '.md', pdf: '.pdf' };
const SAID: Readonly<Record<string, string>> = {
  gone: 'There is no such document in this project.', outside: 'This document is outside the project folder.', 'too-large': 'This document is too large for a board.',
  'not-a-document': 'This kind of file cannot stand on a board.', 'not-editable': 'This document can only be read.', changed: 'The document was changed somewhere else. Look at it again first.',
};
/** The sentence for a refusal of the documents' door. */
export const embedSaid = (reason: string): string => SAID[reason] ?? SAID.gone!;

async function textOf(root: string, kind: EmbedKind, path: string): Promise<{ readonly text: string; readonly bytes?: Uint8Array; readonly version: string }> {
  if (docKind(path) !== kind) refuse(embedSaid('not-a-document'));
  const seen = await readDoc(root, sourcePathOf(path));
  if (!seen.ok) return refuse(embedSaid(seen.reason));
  if (kind === 'pdf') return { text: '', bytes: seen.bytes, version: seen.version };
  if (seen.text === undefined) return refuse(embedSaid('not-a-document'));
  if (seen.bytes.length > MOST[kind]) refuse(embedSaid('too-large'));
  return { text: seen.text, version: seen.version };
}

/** A text from outside as a new document of the project. A name that is taken gets a number; the same text under the same name is the same document. */
export async function keepEmbedText(root: string, kind: unknown, name: unknown, text: unknown, author?: { provider: string; model: string }): Promise<string> {
  if (!isEmbedKind(kind)) return refuse(embedSaid('not-a-document'));
  if (kind === 'pdf' || typeof text !== 'string') return refuse('A new document needs its text.'); // a PDF comes with its bytes: keepEmbedPdf
  if (Buffer.byteLength(text) > MOST[kind]) refuse(embedSaid('too-large'));
  return freeName(root, kind, name, (path) => createDoc(root, path, text), (there) => there.text === text, async (path, version) => {
    if (author?.provider.trim() && author.model.trim()) await updateReview(root, async (store) => {
      store.authors ??= {}; store.authors[path] = { version, provider: author.provider, model: author.model };
    });
    debug.log('design.embeds', 'kept', { kind, path, bytes: Buffer.byteLength(text) });
  });
}

/** The same for a PDF: its bytes, as they are. */
export async function keepEmbedPdf(root: string, name: unknown, bytes: Uint8Array): Promise<string> {
  return freeName(root, 'pdf', name, (path) => writePdf(root, path, bytes), (there) => Buffer.compare(there.bytes, bytes) === 0, async (path) => { debug.log('design.embeds', 'kept', { kind: 'pdf', path, bytes: bytes.length }); });
}

type Kept = Awaited<ReturnType<typeof createDoc>>;
async function freeName(root: string, kind: EmbedKind, name: unknown, keep: (path: string) => Promise<Kept>, same: (there: { readonly text?: string; readonly bytes: Uint8Array }) => boolean, kept: (path: string, version: string) => Promise<void>): Promise<string> {
  const said = typeof name === 'string' ? name.split(/[\\/]/u).pop()! : '';
  const stem = said.replace(/\.(?:md|markdown|html?|txt|pdf)$/iu, '').normalize('NFC').replace(/[^\p{L}\p{N}_ -]+/gu, '-').replace(/^[-\s]+|[-\s]+$/gu, '').slice(0, 60) || 'note';
  const docs = join(realpathSync(root), 'docs');
  try { if (!lstatSync(docs).isDirectory()) refuse(embedSaid('outside')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; mkdirSync(docs); }
  const NAMES = 1000; // not-policy: ends the search for a free name
  for (let n = 1; n < NAMES; n += 1) {
    const path = `${EMBED_FOLDER}/${stem}${n > 1 ? `-${n}` : ''}${ENDING[kind]}`, made = await keep(path);
    if (made.ok) { await kept(path, made.version); return path; }
    if (made.reason !== 'exists') return refuse(embedSaid(made.reason));
    const there = await readDoc(root, path);
    if (there.ok && same(there)) return path;
  }
  return refuse(embedSaid('outside'));
}

type Asked = NonNullable<NewLayer['embed']>;
export interface EmbedPlace {
  readonly root: string;
  /** The folder of another project of this computer, or null. */
  readonly folderOf: (project: string) => string | null;
  readonly save: (path: string, text: string) => Promise<void>;
  readonly author?: { provider: string; model: string };
}

export function embedsOf(board: DesignBoard): readonly { readonly frame: string; readonly layer: DesignLayer; readonly ref: EmbedRef }[] {
  const out: { frame: string; layer: DesignLayer; ref: EmbedRef }[] = [];
  const walk = (frame: string, layers: readonly DesignLayer[]): void => {
    for (const l of layers) { const ref = embedOf(l); if (ref) out.push({ frame, layer: l, ref }); if (l.children) walk(frame, l.children); }
  };
  for (const f of board.frames) walk(f.id, f.layers);
  return out;
}

const namesDocument = (l: NewLayer | undefined): boolean => !!l && (l.embed !== undefined || (Array.isArray(l.children) && l.children.some(namesDocument)));
/** Whether a step reads or writes a document. */
export const touchesDocuments = (ops: unknown): boolean => Array.isArray(ops) && (ops as CanvasOp[]).some((op) => op?.op === 'add-embed' || op?.op === 'set-embed' || (op?.op === 'add-layer' && namesDocument(op.layer)) || (op?.op === 'add-frame' && Array.isArray(op.layers) && op.layers.some(namesDocument)));

/** Steps that name a text or a document of another project become steps that name a document of this one. What cannot be read is refused before the board changes. */
export async function settleEmbeds(ops: readonly CanvasOp[], board: DesignBoard, place: EmbedPlace): Promise<readonly CanvasOp[]> {
  const settle = async (asked: Asked | undefined): Promise<Asked> => {
    if (!asked || !isEmbedKind(asked.kind)) return refuse(embedSaid('not-a-document'));
    const { kind, name } = asked;
    if (asked.text !== undefined) return { kind, doc: await keepEmbedText(place.root, kind, name, asked.text, place.author), ...(name ? { name } : {}) };
    const doc = asked.doc ?? '';
    if (asked.from === undefined) { await textOf(place.root, kind, doc); return asked; }
    const other = place.folderOf(asked.from);
    if (!other) return refuse(embedSaid('gone'));
    if (realpathSync(other) === realpathSync(place.root)) { await textOf(place.root, kind, doc); return { kind, doc }; }
    const seen = await textOf(other, kind, doc);
    if (!seen.bytes) return { kind, doc: await keepEmbedText(place.root, kind, doc, seen.text) };
    const page = embedPageOf(doc);
    return { kind, doc: `${await keepEmbedPdf(place.root, embedName(sourcePathOf(doc)), seen.bytes)}${page ? `#page=${page}` : ''}` };
  };
  const layer = async (l: NewLayer): Promise<NewLayer> => {
    if (!namesDocument(l)) return l;
    const children: NewLayer[] = [];
    for (const c of l.children ?? []) children.push(await layer(c));
    return { ...l, ...(l.embed ? { embed: await settle(l.embed) } : {}), ...(l.children ? { children } : {}) };
  };
  const out: CanvasOp[] = [];
  for (const op of ops) {
    if (op?.op === 'add-embed') out.push({ ...op, embed: await settle(op.embed) });
    else if (op?.op === 'add-layer') out.push({ ...op, layer: await layer(op.layer) });
    else if (op?.op === 'add-frame' && op.layers?.length) { const layers: NewLayer[] = []; for (const l of op.layers) layers.push(await layer(l)); out.push({ ...op, layers }); }
    else if (op?.op === 'set-embed') {
      const found = embedsOf(board).find((e) => e.layer.id === op.layer && e.frame === op.frame);
      if (!found) return refuse(`There is no document ${op.layer} in ${op.frame}`);
      if (op.text === undefined) { await textOf(place.root, found.ref.kind, op.doc ?? ''); out.push(op); continue; }
      if (typeof op.text !== 'string' || Buffer.byteLength(op.text) > MOST[found.ref.kind]) return refuse(embedSaid('too-large'));
      await textOf(place.root, found.ref.kind, found.ref.path);
      await place.save(found.ref.path, op.text); // its versions are the document's own; the board has no step for it
    } else out.push(op);
  }
  return out;
}

/** The hash of a document, read again only when the file changed. */
const known = new Map<string, { readonly at: string; readonly version: string }>();
const KNOWN_MOST = 2000; // not-policy: keeps the list small in a long life
async function versionOf(root: string, path: string): Promise<string | null> {
  const key = `${root}\0${path}`;
  try {
    const seen = lstatSync(join(root, sourcePathOf(path))), at = `${seen.ino}:${seen.size}:${seen.mtimeMs}`, had = known.get(key);
    if (had?.at === at) return had.version;
    const read = await readDoc(root, sourcePathOf(path));
    if (!read.ok) return null;
    if (known.size >= KNOWN_MOST) known.clear();
    known.set(key, { at, version: read.version });
    return read.version;
  } catch { return null; }
}

/** What this computer last saw of each document on each board. A board that came from another computer is not drawn again because the files here
 *  differ: otherwise two computers would answer each other for ever, and a board from a stranger could name a file of this one. */
const hereFile = (root: string): string => join(root, '.elanous', 'design', 'embeds-here.json');
function readHere(root: string): Record<string, string> {
  try { const kept: unknown = JSON.parse(readFileSync(hereFile(root), 'utf8')); return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept as Record<string, string> : {}; } catch { return {}; }
}

/** The pictures beside a document, read through the same door as the document and made small. What is not there stays a word in brackets. */
async function picturesBeside(root: string, path: string, text: string, sharp: typeof import('sharp')): Promise<ReadonlyMap<string, StillPicture>> {
  const MOST_PICTURES = 12, WIDE = 1200; // not-policy: what one part of a board can show at once, and how sharp
  const out = new Map<string, StillPicture>();
  for (const url of picturesOf(text).slice(0, MOST_PICTURES)) {
    if (/^[a-z][a-z0-9+.-]*:|^[/#]/iu.test(url)) continue;
    let name: string;
    try { name = decodeURIComponent(url.split(/[?#]/u, 1)[0]!); } catch { continue; }
    const seen = await readPicture(root, posix.normalize(posix.join(posix.dirname(path), name)));
    if (!seen.ok) continue;
    try {
      const made = await sharp(seen.bytes).rotate().resize({ width: WIDE, height: WIDE, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
      out.set(url, { href: `data:image/png;base64,${made.data.toString('base64')}`, w: made.info.width, h: made.info.height });
    } catch { /* not a picture that can be read */ }
  }
  return out;
}

/** How many pages a PDF has; null when it cannot be read, as with a locked one. */
async function pagesIn(bytes: Uint8Array): Promise<number | null> {
  try {
    const { PDFParse } = await import('pdf-parse'), file = new PDFParse({ data: new Uint8Array(bytes) });
    try { return (await file.getInfo()).total; } finally { await file.destroy(); }
  } catch { return null; }
}

/** The picture of a document, twice as sharp as its place as far as a board keeps it. */
async function still(root: string, path: string, { text, bytes }: { readonly text: string; readonly bytes?: Uint8Array }, w: number, h: number): Promise<string> {
  const loaded = await import('sharp'), sharp = (loaded.default ?? loaded) as typeof import('sharp');
  const scale = Math.min(2, 1600 / Math.max(w, h)), wide = Math.max(1, Math.round(w * scale)), high = Math.max(1, Math.round(h * scale)); // not-policy: twice, up to the longest side a picture of a board has
  const drawn = bytes ? pdfStill(embedName(sourcePathOf(path)), embedPageOf(path) ?? 1, await pagesIn(bytes), w, h) : markdownStill(text, w, h, await picturesBeside(root, sourcePathOf(path), text, sharp));
  const svg = drawn.replace(/ width="[\d.]+" height="[\d.]+"/u, ` width="${wide}" height="${high}"`);
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

export interface EmbedStore {
  loadBoard(id: string): DesignBoard | null;
  /** Changes the board without a step to undo. */
  redraw(id: string, next: (board: DesignBoard) => DesignBoard): DesignBoard;
}
const busy = new Map<string, Promise<DesignBoard>>();

/**
 * The board with the pictures of its documents as the files are now. `mine`: layers a hand on this computer just made or changed; `'all'` after an
 * undo, which brings an older picture back. Never a step of its own to undo.
 */
export async function freshEmbeds(root: string, store: EmbedStore, board: DesignBoard, mine: ReadonlySet<string> | 'all' = new Set()): Promise<DesignBoard> {
  if (!embedsOf(board).length) return board;
  const key = `${root}\0${board.id}`, before = busy.get(key);
  const work = (async () => {
    if (before) await before.catch(() => undefined);
    const now = before ? store.loadBoard(board.id) ?? board : board, here = readHere(root), next = { ...here };
    const drawn = new Map<string, { readonly was: string; readonly imageSrc: string; readonly imageData: string }>();
    for (const { layer, ref } of embedsOf(now)) {
      const version = await versionOf(root, ref.path), name = `${now.id}:${layer.id}`, w = Math.round(layer.at?.w ?? 0), h = Math.round(layer.at?.h ?? 0);
      if (version === null || !w || !h) continue; // not on this computer: the last picture stays
      const made = mine !== 'all' && mine.has(layer.id), had = here[name];
      if (!made && had === undefined && ref.seen !== version) continue;
      next[name] = version;
      const sized = ref.w === w && ref.h === h, right = ref.seen === version && sized;
      if (right || !(made || mine === 'all' || had !== version || !sized)) continue;
      try {
        const now = await textOf(root, ref.kind, ref.path), { version: seen } = now;
        drawn.set(layer.id, { was: layer.imageData!, imageSrc: await still(root, ref.path, now, w, h), imageData: embedData({ kind: ref.kind, path: ref.path, seen, w, h }) });
      } catch (error) { delete next[name]; debug.log('design.embeds', 'not-drawn', { path: ref.path, error: String(error) }, { level: 'warn' }); }
    }
    const put = (layers: readonly DesignLayer[]): readonly DesignLayer[] => layers.map((l) => {
      const to = drawn.get(l.id), children = l.children && put(l.children);
      return { ...l, ...(to && l.imageData === to.was ? { imageSrc: to.imageSrc, imageData: to.imageData } : {}), ...(children ? { children } : {}) };
    });
    const saved = drawn.size ? store.redraw(now.id, (b) => ({ ...b, frames: b.frames.map((f) => ({ ...f, layers: put(f.layers) })) })) : now;
    if (JSON.stringify(next) !== JSON.stringify(here)) writeFileAtomic(hereFile(root), JSON.stringify(next));
    if (drawn.size) debug.log('design.embeds', 'drawn', { board: now.id, layers: drawn.size });
    return saved;
  })();
  busy.set(key, work);
  try { return await work; } finally { if (busy.get(key) === work) busy.delete(key); }
}

/** Another project gets the documents of a board along with it. One that is there already is left alone. */
export async function takeEmbedsAlong(from: string, to: string, board: DesignBoard): Promise<void> {
  for (const { ref } of embedsOf(board)) {
    const path = sourcePathOf(ref.path), seen = await readDoc(from, path);
    if (!seen.ok || (seen.text === undefined && ref.kind !== 'pdf')) continue;
    const above = path.split('/').slice(0, -1);
    for (let i = 1; i <= above.length; i += 1) mkdirSync(join(to, ...above.slice(0, i)), { recursive: true });
    await (seen.text === undefined ? writePdf(to, path, seen.bytes) : createDoc(to, path, seen.text));
  }
}
