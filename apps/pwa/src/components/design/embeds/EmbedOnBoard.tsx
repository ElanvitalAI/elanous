'use client';

// DESIGN-EMBEDS — a document on the board. The board keeps a picture of it, which is drawn by free-canvas.ts like every picture; on top of it stands
// the document itself, in the page's own Markdown view, where the browser can draw it inside a drawing. What is on top never takes the pointer:
// the part is moved, sized and chosen like any other, and the wheel turns its text while it is chosen.
import { useEffect, useMemo, useState } from 'react';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { linkedPath } from '@/components/markdown/markdown-rules';
import { read, readPicture, type DocsClient } from '@/lib/design/design-docs-client';
import { useWords } from '@/lib/screen-words';
import { PdfCardPage } from './PdfCardPage';
import { embedPageOf, type EmbedRef } from '../../../../../../src/design/embeds/embed-ref';

export type EmbedState = { readonly at: 'loading' | 'gone' | 'other' } | { readonly at: 'here'; readonly text: string; /** A PDF. */ readonly blob?: Blob };

/** `other`: the file on this computer is not the one the picture was made of, so the picture is what stands. */
export function useEmbed(docs: DocsClient, ref: EmbedRef): EmbedState {
  const [seen, setSeen] = useState<{ readonly path: string; readonly state: EmbedState }>({ path: ref.path, state: { at: 'loading' } });
  useEffect(() => {
    if (!ref.seen) return; // just put there: the service makes the picture and answers with the board
    let live = true;
    void read(docs, ref.path).then((doc) => {
      if (live) setSeen({ path: ref.path, state: !doc.ok ? { at: 'gone' } : doc.version !== ref.seen || (doc.text === undefined && !doc.blob) ? { at: 'other' } : { at: 'here', text: doc.text ?? '', ...(doc.blob ? { blob: doc.blob } : {}) } });
    }, () => { /* no answer now: the picture stays */ });
    return () => { live = false; };
  }, [docs, ref.path, ref.seen]);
  return seen.path === ref.path ? seen.state : { at: 'loading' };
}

/** Safari draws what lies inside a drawing at a wrong place; there the picture stands, and a double press opens the document. */
export const drawsInside = (agent = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean => /Chrome\/|Chromium\/|Electron\//u.test(agent);

export function EmbedOnBoard({ docs, embed, id, w, h, live }: { readonly docs: DocsClient; readonly embed: EmbedRef; readonly id: string; readonly w: number; readonly h: number; readonly live: boolean }) {
  const t = useWords(), state = useEmbed(docs, embed);
  const pictures = useMemo(() => new Map<string, Promise<string | undefined>>(), []);
  const imageSrc = useMemo(() => (src: string): string | Promise<string | undefined> => {
    if (/^data:/iu.test(src)) return src;
    const place = /^[a-z][a-z0-9+.-]*:|^\/\//iu.test(src) ? undefined : linkedPath(embed.path, src)?.path; // a board that is opened asks no foreign address
    let known = pictures.get(src);
    if (!known) pictures.set(src, known = !place ? Promise.resolve(undefined) : readPicture(docs, place).then((p) => (p.ok ? URL.createObjectURL(p.blob) : undefined), () => undefined));
    return known;
  }, [docs, embed.path, pictures]);
  useEffect(() => () => { for (const one of pictures.values()) void one.then((url) => { if (url) URL.revokeObjectURL(url); }); pictures.clear(); }, [pictures]);
  if (state.at === 'loading') return null;
  if (state.at !== 'here') {
    const words = t(state.at === 'gone' ? 'The document itself is not on this computer. This is its last picture.' : 'The document on this computer says something else.');
    return <g data-el="design.embed.says" style={{ pointerEvents: 'none' }}><rect x={0} y={Math.max(0, h - 28)} width={w} height={Math.min(28, h)} fill="#1d2751" fillOpacity={0.92} />
      <text x={12} y={h - 10} fill="#ffffff" fontSize={12} fontFamily="Pretendard Variable, Pretendard, sans-serif" textLength={words.length * 12 > w - 24 ? w - 24 : undefined} lengthAdjust="spacingAndGlyphs">{words}</text></g>;
  }
  if (state.blob) return <PdfCardPage file={state.blob} page={embedPageOf(embed.path) ?? 1} w={w} h={h} />;
  if (!live) return null;
  return (
    <foreignObject x={0} y={0} width={w} height={h} style={{ pointerEvents: 'none' }}>
      <div data-el="design.embed.page" data-embed-scroll={id} data-theme="elanous-light" className="h-full w-full overflow-auto rounded-lg border border-border bg-white p-5 text-foreground">
        <MarkdownView markdown={state.text} imageSrc={imageSrc} />
      </div>
    </foreignObject>
  );
}
