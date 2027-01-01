/**
 * DESIGN-EMBEDS — a document that stands on a board. The document is a real file of the project; the board keeps a picture of it (`imageSrc`) and,
 * in `imageData`, a very small PNG that carries only where the document lies: its kind, its path, and what the picture was made from. Older
 * versions know both fields and give them back when they save, so they show the picture and lose nothing; a field of its own they would drop.
 * Nothing of the document's words is in here. Pure: the page and the service read it.
 */
export const EMBED_KINDS = ['markdown', 'pdf'] as const;
export type EmbedKind = (typeof EMBED_KINDS)[number];
export interface EmbedRef {
  readonly kind: EmbedKind;
  /** Inside the project folder. */
  readonly path: string;
  /** Hash of the document the picture shows; empty while there is none. */
  readonly seen: string;
  /** The size the picture was made for. */
  readonly w: number;
  readonly h: number;
  /** Optional PDF page shown by this card (one-based). */
  readonly page?: number;
}
/** Where documents that come from outside are kept, beside the project's own. */
export const EMBED_FOLDER = 'docs/embeds';
/** One light point: what stands there until the first picture is made. */
export const NO_STILL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

const HEAD = 33; // not-policy: a PNG's signature and its first part; ours stands behind them
const OURS = 'elEm'; // lower case first: a program that does not know this part passes it over
const PATH_MOST = 1024; // not-policy: longer than any path a person makes
const HASH = /^(?:[0-9a-f]{64})?$/u;
const pageOf = (path: string): number | undefined => {
  const fragment = path.split('#', 2)[1] ?? '';
  const value = new URLSearchParams(fragment).get('page');
  const page = value ? Number(value) : NaN;
  return Number.isInteger(page) && page > 0 ? page : undefined;
};
export const sourcePathOf = (path: string): string => path.split('#', 1)[0]!;
export const embedPageOf = pageOf;

const bytesOf = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
export const crc = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
  return (c ^ 0xffffffff) >>> 0;
};
/** A path a document of the project can have; the service looks again at the real files. */
export const isEmbedPath = (path: unknown): path is string => typeof path === 'string' && path.length > 0 && path.length <= PATH_MOST && !/[\\\0]|^\/|^[a-z]:/iu.test(sourcePathOf(path)) && !sourcePathOf(path).split('/').some((p) => p === '' || p.startsWith('.'));
export const isEmbedKind = (kind: unknown): kind is EmbedKind => (EMBED_KINDS as readonly unknown[]).includes(kind);

export function embedData(ref: EmbedRef): string {
  const plain = bytesOf(NO_STILL.slice(NO_STILL.indexOf(',') + 1)), said = new TextEncoder().encode(OURS + JSON.stringify([ref.kind, ref.path, ref.seen, ref.w, ref.h, ...(ref.page === undefined ? [] : [ref.page])]));
  const out = new Uint8Array(plain.length + said.length + 8), view = new DataView(out.buffer);
  out.set(plain.subarray(0, HEAD)); view.setUint32(HEAD, said.length - 4); out.set(said, HEAD + 4); view.setUint32(HEAD + 4 + said.length, crc(said)); out.set(plain.subarray(HEAD), HEAD + 8 + said.length);
  return `data:image/png;base64,${btoa(String.fromCharCode(...out))}`;
}

/** What document this layer shows, or null for every other layer. */
export function embedOf(layer: { readonly kind: string; readonly imageData?: string }): EmbedRef | null {
  if (layer.kind !== 'image' || !layer.imageData || layer.imageData.length > PATH_MOST * 8) return null;
  try {
    const bytes = bytesOf(layer.imageData.slice(layer.imageData.indexOf(',') + 1)), size = new DataView(bytes.buffer).getUint32(HEAD), text = new TextDecoder().decode(bytes.subarray(HEAD + 4, HEAD + 8 + size));
    if (!text.startsWith(OURS)) return null;
    const [kind, path, seen, w, h, page] = JSON.parse(text.slice(OURS.length)) as unknown[];
    return isEmbedKind(kind) && isEmbedPath(path) && typeof seen === 'string' && HASH.test(seen) && Number.isFinite(w) && Number.isFinite(h)
      ? { kind, path, seen, w: w as number, h: h as number, ...(Number.isInteger(page) && (page as number) > 0 ? { page: page as number } : {}) } : null;
  } catch { return null; }
}

/** The first size of a document on a frame. */
export function embedSize(_kind: EmbedKind, frame?: { readonly width: number; readonly height: number }): { readonly width: number; readonly height: number } {
  const [w, h] = [440, 560]; // not-policy: a first size a person then changes
  return { width: frame ? Math.min(w, Math.max(120, frame.width - 48)) : w, height: frame ? Math.min(h, Math.max(120, frame.height - 48)) : h };
}

/** `내부 문서 `plan`` → plan */
export const embedName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.\w+$/u, '');
