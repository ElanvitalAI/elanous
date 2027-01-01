// Notes share the review store's atomic, fail-closed writer.
import { randomUUID } from 'node:crypto';
import { readDoc } from './doc-files.js';
import { updateReview } from './doc-review.js';

type Anchor = { kind: 'quote'; quote: string; before: string; after: string } | { kind: 'element'; id: string } | { kind: 'page-area'; page: number; x: number; y: number };
export type FingerStroke = { points: { x: number; y: number }[]; width: number; height: number };
type Note = { id: string; path: string; text: string; author: string; timestamp: string; resolved: boolean; anchor: Anchor; stroke?: FingerStroke; thumbnail?: string };

export function anchorOf(value: unknown): Anchor | null {
  if (!value || typeof value !== 'object') return null;
  const a = value as Record<string, unknown>;
  if (a.kind === 'quote' && typeof a.quote === 'string' && a.quote.length && typeof a.before === 'string' && typeof a.after === 'string') return { kind: 'quote', quote: a.quote, before: a.before, after: a.after };
  if (a.kind === 'element' && typeof a.id === 'string' && a.id.length) return { kind: 'element', id: a.id };
  if (a.kind === 'page-area' && typeof a.page === 'number' && Number.isInteger(a.page) && typeof a.x === 'number' && Number.isFinite(a.x) && typeof a.y === 'number' && Number.isFinite(a.y)) return { kind: 'page-area', page: a.page, x: a.x, y: a.y };
  return null;
}
export function strokeOf(value: unknown): FingerStroke | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const stroke = value as Record<string, unknown>;
  if (!Array.isArray(stroke.points) || stroke.points.length < 2 || typeof stroke.width !== 'number' || !Number.isFinite(stroke.width) || typeof stroke.height !== 'number' || !Number.isFinite(stroke.height)) return undefined;
  const points = stroke.points.filter((point): point is { x: number; y: number } => !!point && typeof point === 'object' && typeof (point as Record<string, unknown>).x === 'number' && typeof (point as Record<string, unknown>).y === 'number') as { x: number; y: number }[];
  return points.length === stroke.points.length ? { points, width: stroke.width, height: stroke.height } : undefined;
}
function location(text: string | undefined, anchor: Anchor): number | null {
  if (anchor.kind === 'page-area') return 0;
  if (text === undefined) return null;
  if (anchor.kind === 'quote') {
    const matches: number[] = [];
    let from = 0;
    for (;;) {
      const at = text.indexOf(anchor.quote, from);
      if (at < 0) break;
      matches.push(at); from = at + 1;
    }
    if (matches.length === 1) return matches[0]!;
    const contextual = matches.filter(at => text.slice(0, at).endsWith(anchor.before) && text.slice(at + anchor.quote.length).startsWith(anchor.after));
    return contextual.length === 1 ? contextual[0]! : null;
  }
  try {
    const doc = JSON.parse(text) as { elements?: { id?: unknown; isDeleted?: unknown }[]; nodes?: { id?: unknown }[] };
    return [...(Array.isArray(doc.elements) ? doc.elements : []), ...(Array.isArray(doc.nodes) ? doc.nodes : [])].some(e => e && e.id === anchor.id && !('isDeleted' in e && e.isDeleted)) ? 0 : null;
  } catch { return null; }
}
export async function addNote(folder: string, path: string, text: string, author: string, anchor: Anchor, stroke?: FingerStroke, thumbnail?: string) {
  const doc = await readDoc(folder, path);
  if (!doc.ok) return doc;
  if (location(doc.text, anchor) === null) return { ok: false, reason: 'anchor-not-found' } as const;
  return updateReview(folder, async store => {
    const notes = (store.placeNotes ?? []) as Note[];
    if (!Array.isArray(notes)) throw new Error('Invalid place notes');
    const note: Note = { id: randomUUID(), path, text, author, timestamp: new Date().toISOString(), resolved: false, anchor, ...(stroke ? { stroke } : {}), ...(thumbnail ? { thumbnail } : {}) };
    store.placeNotes = [...notes, note];
    return { ok: true, note } as const;
  });
}
/** The note was dealt with: it is kept, but not shown on the document any more. */
export async function finishNote(folder: string, path: string, id: string) {
  return updateReview(folder, async store => {
    const notes = (store.placeNotes ?? []) as Note[];
    if (!Array.isArray(notes) || !notes.some(note => note.id === id && note.path === path)) return { ok: false, reason: 'gone' } as const;
    store.placeNotes = notes.map(note => note.id === id && note.path === path ? { ...note, resolved: true } : note);
    return { ok: true } as const;
  });
}
export async function listNotes(folder: string) {
  return updateReview(folder, async store => {
    const notes = (store.placeNotes ?? []) as Note[];
    if (!Array.isArray(notes)) throw new Error('Invalid place notes');
    return Promise.all(notes.map(async note => {
      const doc = await readDoc(folder, note.path);
      const offset = doc.ok ? location(doc.text, note.anchor) : null;
      return { ...note, placed: offset !== null, offset };
    }));
  });
}
