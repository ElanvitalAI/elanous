'use client';

// DOCS-PHONE-MARK-WITH-A-FINGER — a mark holds on to the line of the text, or to the page of a PDF, it was drawn on. Its points are parts of that
// line or page, so it goes along when the document scrolls, grows or is shown in another width.
import type { EditorView } from '@codemirror/view';
import { DESIGN_DOCS_API, type DocKind, type DocsClient } from './design-docs-client';
import { withProject } from './design-project';

export interface FingerPoint {
  readonly x: number;
  readonly y: number;
}

export type FingerAnchor =
  | { readonly kind: 'quote'; readonly quote: string; readonly before: string; readonly after: string }
  | { readonly kind: 'element'; readonly id: string }
  | { readonly kind: 'page-area'; readonly page: number; readonly x: number; readonly y: number };

export interface FingerStroke {
  readonly points: readonly FingerPoint[];
  readonly width: number;
  readonly height: number;
}

export interface FingerNote {
  readonly id: string;
  readonly path: string;
  readonly text: string;
  readonly author: string;
  readonly timestamp: string;
  readonly resolved: boolean;
  readonly anchor: FingerAnchor;
  readonly stroke?: FingerStroke;
  readonly placed?: boolean;
  readonly offset?: number | null;
}

/** A place on the screen. */
export interface Box { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

/** Only where a mark can hold on: a drawing or a map has no line and no page of its own. */
export const canBeMarked = (kind: DocKind): boolean => kind === 'markdown' || kind === 'pdf';

const AROUND = 80; // not-policy: tells two equal lines apart

/** The line of the text that is meant at this height; beside an empty one the nearest with words. */
export function lineAnchor(view: EditorView, clientY: number): FingerAnchor | null {
  const doc = view.state.doc, first = doc.lineAt(view.lineBlockAtHeight(clientY - view.documentTop).from).number;
  for (let away = 0; away < doc.lines; away += 1) {
    for (const n of away ? [first - away, first + away] : [first]) {
      if (n < 1 || n > doc.lines) continue;
      const line = doc.line(n);
      if (line.text.trim()) return { kind: 'quote', quote: line.text, before: doc.sliceString(Math.max(0, line.from - AROUND), line.from), after: doc.sliceString(line.to, Math.min(doc.length, line.to + AROUND)) };
    }
  }
  return null;
}

/** Where the words of a mark stand now: the only place, or the one with the same words around it. As in src/design/docs/doc-notes.ts. */
export function placeOfQuote(text: string, anchor: Extract<FingerAnchor, { kind: 'quote' }>): number | null {
  const all: number[] = [];
  for (let at = text.indexOf(anchor.quote); at >= 0; at = text.indexOf(anchor.quote, at + 1)) all.push(at);
  if (all.length === 1) return all[0]!;
  const same = all.filter((at) => text.slice(0, at).endsWith(anchor.before) && text.startsWith(anchor.after, at + anchor.quote.length));
  return same.length === 1 ? same[0]! : null;
}

/** The pages of an open PDF; the small ones at its side are not meant. */
export const pagesOf = (surface: Element): HTMLElement[] => [...surface.querySelectorAll<HTMLElement>('[data-page]')].filter((page) => !page.closest('[data-el="design.docs.pdf.strip"]'));

/** The page at this height, or the nearest one. */
export function pageAnchor(surface: Element, clientX: number, clientY: number): FingerAnchor | null {
  let best: { far: number; anchor: FingerAnchor } | null = null;
  for (const page of pagesOf(surface)) {
    const box = page.getBoundingClientRect(), far = Math.max(box.top - clientY, clientY - box.top - box.height, 0), n = Number(page.dataset.page);
    if (box.width > 0 && Number.isInteger(n) && (!best || far < best.far)) best = { far, anchor: { kind: 'page-area', page: n, x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height } };
  }
  return best?.anchor ?? null;
}

/** Where the thing a mark holds on to is on the screen now, also when it is scrolled away; null: it is not there any more. */
export function boxOf(anchor: FingerAnchor, surface: Element, view: EditorView | null): Box | null {
  if (anchor.kind === 'page-area') return pagesOf(surface).find((page) => Number(page.dataset.page) === anchor.page)?.getBoundingClientRect() ?? null;
  if (anchor.kind !== 'quote' || !view) return null;
  const at = placeOfQuote(view.state.doc.toString(), anchor);
  if (at === null) return null;
  const line = view.lineBlockAt(at), text = view.contentDOM.getBoundingClientRect();
  return { left: text.left, top: view.documentTop + line.top, width: text.width, height: line.height };
}

const TAP = 8, RING = 18, STEPS = 16; // not-policy: a press that hardly moves is meant as a small ring
/** What the finger drew; a mere press becomes a ring around it. */
export function drawnLine(points: readonly FingerPoint[]): readonly FingerPoint[] {
  const first = points[0];
  if (!first || points.some((p) => Math.hypot(p.x - first.x, p.y - first.y) > TAP)) return points;
  return Array.from({ length: STEPS + 1 }, (_, i) => ({ x: first.x + RING * Math.cos((i / STEPS) * 2 * Math.PI), y: first.y + RING * Math.sin((i / STEPS) * 2 * Math.PI) }));
}

/** Points on the screen as parts of the box they belong to. */
export function strokeIn(points: readonly FingerPoint[], box: Box): FingerStroke {
  const width = Math.max(1, box.width), height = Math.max(1, box.height);
  return { points: points.map((p) => ({ x: (p.x - box.left) / width, y: (p.y - box.top) / height })), width, height };
}

/** And back: where they are now, seen from `from`. */
export const strokeAt = (stroke: FingerStroke, box: Box, from: { readonly left: number; readonly top: number }): readonly FingerPoint[] =>
  stroke.points.map((p) => ({ x: box.left + p.x * box.width - from.left, y: box.top + p.y * box.height - from.top }));

export const middleOf = (points: readonly FingerPoint[]): FingerPoint => {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
};

const noteAddress = (more: string): string => withProject(`${DESIGN_DOCS_API}${more}`);
const send = (client: DocsClient, path: string, action: string, body: object): Promise<Response> => client.fetchResponse(noteAddress(`?path=${encodeURIComponent(path)}&action=${action}`), {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

/** Why it was not kept: the line is not in the saved file yet, or something else. */
export type NotKept = 'anchor-not-found' | 'failed';
export async function saveFingerNote(client: DocsClient, path: string, text: string, anchor: FingerAnchor, stroke: FingerStroke): Promise<FingerNote | NotKept> {
  try {
    const body = await (await send(client, path, 'note', { text, author: 'You', anchor, stroke })).json() as { ok?: boolean; note?: FingerNote; reason?: string };
    return body.ok === true && body.note ? body.note : body.reason === 'anchor-not-found' ? 'anchor-not-found' : 'failed';
  } catch { return 'failed'; }
}

export async function finishFingerNote(client: DocsClient, note: FingerNote): Promise<boolean> {
  try { return ((await (await send(client, note.path, 'note-done', { id: note.id })).json()) as { ok?: boolean }).ok === true; } catch { return false; }
}

export async function loadFingerNotes(client: DocsClient, path: string): Promise<readonly FingerNote[]> {
  try {
    const response = await client.fetchResponse(noteAddress('?action=notes'));
    const body = await response.json() as { ok?: boolean; notes?: FingerNote[] };
    return response.ok && body.ok === true && Array.isArray(body.notes) ? body.notes.filter((note) => note.path === path && note.stroke !== undefined && !note.resolved) : [];
  } catch { return []; } // the document is read all the same
}
