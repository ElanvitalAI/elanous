// Opening a PDF of the project with pdf.js. Nothing in the file runs and nothing is fetched from outside: the worker, the character maps,
// the fonts and the picture decoders are our own files under public/pdfjs.
export const PDF_ASSETS = '/app/pdfjs/';

export type PdfLibrary = typeof import('pdfjs-dist');

/** What every file is opened with. No script engine is given, and text in the file is never turned into a program. */
export const PDF_OPTIONS = {
  cMapUrl: `${PDF_ASSETS}cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${PDF_ASSETS}standard_fonts/`,
  wasmUrl: `${PDF_ASSETS}wasm/`,
  iccUrl: `${PDF_ASSETS}iccs/`,
  isEvalSupported: false,
  enableXfa: false,
} as const;

export async function pdfLibrary(): Promise<PdfLibrary> {
  const library = await import('pdfjs-dist/legacy/build/pdf.mjs') as unknown as PdfLibrary;
  library.GlobalWorkerOptions.workerSrc = `${PDF_ASSETS}pdf.worker.min.mjs`;
  return library;
}

/** Letters only, in one form, so that a word broken by a space or a line end is still found. */
const flat = (text: string): string => text.normalize('NFC').toLowerCase().replace(/\s+/gu, '');

export interface Part { readonly piece: number; readonly from: number; readonly to: number }

const letterGroups = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Each place `words` stands on a page: which letters of which text pieces it covers. */
export function findIn(pieces: readonly string[], words: string): Part[][] {
  const wanted = flat(words);
  if (!wanted) return [];
  let all = '';
  const owner: Part[] = [];
  pieces.forEach((piece, index) => {
    for (const { segment, index: from } of letterGroups.segment(piece)) {
      const letters = flat(segment);
      all += letters;
      for (let i = 0; i < letters.length; i += 1) owner.push({ piece: index, from, to: from + segment.length });
    }
  });
  const found: Part[][] = [];
  for (let at = all.indexOf(wanted); at >= 0; at = all.indexOf(wanted, at + wanted.length)) {
    const parts: { piece: number; from: number; to: number }[] = [];
    for (const one of owner.slice(at, at + wanted.length)) {
      const last = parts.at(-1);
      if (last?.piece === one.piece) last.to = one.to; else parts.push({ ...one });
    }
    found.push(parts);
  }
  return found;
}

export interface Stretch { readonly from: number; readonly to: number; readonly here: boolean }
/** A text cut into what is marked and what is not, in order. `stretches` do not overlap. */
export function cut(text: string, stretches: readonly Stretch[]): { readonly text: string; readonly mark: 'found' | 'here' | null }[] {
  const out: { text: string; mark: 'found' | 'here' | null }[] = [];
  let at = 0;
  for (const one of [...stretches].sort((a, b) => a.from - b.from)) {
    if (one.from > at) out.push({ text: text.slice(at, one.from), mark: null });
    out.push({ text: text.slice(one.from, one.to), mark: one.here ? 'here' : 'found' });
    at = one.to;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: null });
  return out;
}
