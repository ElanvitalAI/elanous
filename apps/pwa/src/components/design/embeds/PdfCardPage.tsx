'use client';

// DESIGN-EMBEDS — the real page of a PDF on its card. Drawn as a picture, so it stands right in every browser; while it is not there, or when the
// file cannot be read, the cover that the service made stays (pdf-still.ts).
import { useEffect, useState } from 'react';
import { PDF_OPTIONS, pdfLibrary } from '@/lib/design/pdf-open';

const SHARP = 2, WIDE_MOST = 1600; // not-policy: twice, up to the longest side a picture of a board has

export function PdfCardPage({ file, page, w, h }: { readonly file: Blob; readonly page: number; readonly w: number; readonly h: number }) {
  const [src, setSrc] = useState<string | null>(null), wide = Math.min(WIDE_MOST, Math.ceil(w) * SHARP);
  useEffect(() => {
    let live = true, url: string | null = null;
    void (async () => {
      const library = await pdfLibrary(), task = library.getDocument({ data: new Uint8Array(await file.arrayBuffer()), ...PDF_OPTIONS });
      try {
        const pdf = await task.promise, sheet = await pdf.getPage(Math.min(page, pdf.numPages)), viewport = sheet.getViewport({ scale: wide / sheet.getViewport({ scale: 1 }).width });
        const paper = document.createElement('canvas');
        paper.width = Math.floor(viewport.width); paper.height = Math.floor(viewport.height);
        await sheet.render({ canvas: paper, viewport }).promise;
        const picture = await new Promise<Blob | null>((done) => paper.toBlob(done, 'image/png'));
        if (live && picture) { url = URL.createObjectURL(picture); setSrc(url); }
      } finally { await task.destroy(); }
    })().catch(() => undefined); // the cover stays
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [file, page, wide]);
  if (!src) return null;
  return <g data-el="design.embed.pdf-page" style={{ pointerEvents: 'none' }}>
    <rect x={0.5} y={0.5} width={Math.max(0, w - 1)} height={Math.max(0, h - 1)} fill="#ffffff" stroke="#e3e6ee" />
    <image href={src} x={1} y={1} width={Math.max(0, w - 2)} height={Math.max(0, h - 2)} preserveAspectRatio="xMidYMin meet" />
  </g>;
}
