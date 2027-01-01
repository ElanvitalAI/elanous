// Search the document one page at a time without changing or executing the file.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { findIn, type Part } from './pdf-open';

export interface PdfSearchHit {
  readonly page: number;
  readonly parts: readonly Part[];
}

export type PdfSearchResult =
  | { readonly status: 'complete'; readonly hits: readonly PdfSearchHit[]; readonly hasText: boolean }
  | { readonly status: 'cancelled' };

/** Read every page in order. A failed page rejects rather than reporting a misleading zero. */
export async function searchPdf(
  pdf: Pick<PDFDocumentProxy, 'numPages' | 'getPage'>,
  query: string,
  signal?: AbortSignal,
): Promise<PdfSearchResult> {
  const hits: PdfSearchHit[] = [];
  let hasText = false;
  for (let page = 1; page <= pdf.numPages; page += 1) {
    if (signal?.aborted) return { status: 'cancelled' };
    const content = await (await pdf.getPage(page)).getTextContent();
    if (signal?.aborted) return { status: 'cancelled' };
    // pdf.js text layer uses the same text items in the same order.
    const pieces = content.items.flatMap((item) => 'str' in item ? [item.str] : []);
    if (pieces.some((piece) => piece.trim().length > 0)) hasText = true;
    for (const parts of findIn(pieces, query)) hits.push({ page, parts });
  }
  return { status: 'complete', hits, hasText };
}
