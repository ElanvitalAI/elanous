'use client';

// DESIGN-DOC-PDF — a PDF of the project, read in a tab: pages drawn as they come near, a strip of small pages, search (also Korean), zoom
// with the buttons, a pinch or Ctrl+wheel. The file is never written, nothing in it runs and no link of it is followed.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { Minus, PanelLeft, Plus, Search } from 'lucide-react';
import PdfSearchBar from './PdfSearchBar';
import { searchPdf } from '@/lib/design/pdf-search';
import { read, type DocViewProps } from '@/lib/design/design-docs-client';
import { cut, PDF_OPTIONS, pdfLibrary, type Part, type PdfLibrary, type Stretch } from '@/lib/design/pdf-open';
import { useWords } from '@/lib/screen-words';

const NEAR = '800px';
const ZOOM_LEAST = 0.5;
const ZOOM_MOST = 4;
const STEP = 1.25; // not-policy: one press of a zoom button
const within = (zoom: number): number => Math.min(ZOOM_MOST, Math.max(ZOOM_LEAST, zoom));

const CSS = `
.pdf-text{position:absolute;inset:0;overflow:clip;line-height:1;text-align:initial;transform-origin:0 0;z-index:1;text-size-adjust:none;forced-color-adjust:none;--min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor) * var(--min-font-size));--min-font-size-inv:calc(1 / var(--min-font-size))}
.pdf-text :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%;user-select:text;-webkit-user-select:text}
.pdf-text > :not(.markedContent),.pdf-text .markedContent span:not(.markedContent){--font-height:0;--scale-x:1;--rotate:0deg;font-size:calc(var(--text-scale-factor) * var(--font-height));transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv))}
.pdf-text .markedContent{display:contents}
.pdf-text mark{color:transparent;padding:0;border-radius:2px}
.pdf-text mark.pdf-found{background:rgba(255,196,0,.35)}
.pdf-text mark.pdf-found-here{background:rgba(233,80,71,.4)}
`;

interface Size { readonly width: number; readonly height: number }
interface Found { readonly page: number; readonly parts: readonly Part[] }
interface Open { readonly library: PdfLibrary; readonly pdf: PDFDocumentProxy; readonly size: Size }
type Seen = { readonly at: 'opening' } | { readonly at: 'no'; readonly words: string } | ({ readonly at: 'open' } & Open);

function Page({ library, pdf, number, scale, root, fallback, found, here, words }: {
  readonly library: PdfLibrary; readonly pdf: PDFDocumentProxy; readonly number: number; readonly scale: number;
  readonly root: HTMLElement | null; readonly fallback: Size; readonly found: readonly Found[]; readonly here: Found | null; readonly words: boolean;
}) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), text = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState<Size | null>(null);
  const [drawn, setDrawn] = useState<readonly HTMLElement[] | null>(null);
  const [links, setLinks] = useState<readonly { url: string; left: number; top: number; width: number; height: number }[]>([]);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const watch = new IntersectionObserver((entries) => setNear(entries.some((entry) => entry.isIntersecting)), { root, rootMargin: NEAR });
    watch.observe(element);
    return () => watch.disconnect();
  }, [root]);

  useEffect(() => {
    const paper = canvas.current, layer = text.current;
    if (!near || !paper) return;
    let live = true, task: RenderTask | null = null;
    void (async () => {
      const page = await pdf.getPage(number);
      if (!live) return;
      const viewport = page.getViewport({ scale });
      setSize({ width: viewport.width / scale, height: viewport.height / scale });
      const dense = Math.min(window.devicePixelRatio || 1, 2); // not-policy: finer than the eye on a phone only costs memory
      paper.width = Math.floor(viewport.width * dense);
      paper.height = Math.floor(viewport.height * dense);
      task = page.render({ canvas: paper, viewport, transform: dense === 1 ? undefined : [dense, 0, 0, dense, 0, 0] });
      await task.promise;
      if (!live || !words || !layer) return;
      layer.replaceChildren();
      const letters = new library.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport });
      await letters.render();
      if (!live) return;
      setDrawn(letters.textDivs);
      // A link is not pressed here: its address shows when the pointer rests on it.
      const notes = await page.getAnnotations();
      if (!live) return;
      setLinks(notes.flatMap((note: { subtype?: string; url?: string; unsafeUrl?: string; rect: number[] }) => {
        const url = note.url ?? note.unsafeUrl;
        if (note.subtype !== 'Link' || !url) return [];
        const [ax, ay] = viewport.convertToViewportPoint(note.rect[0]!, note.rect[1]!);
        const [bx, by] = viewport.convertToViewportPoint(note.rect[2]!, note.rect[3]!);
        return [{ url, left: Math.min(ax!, bx!), top: Math.min(ay!, by!), width: Math.abs(bx! - ax!), height: Math.abs(by! - ay!) }];
      }));
    })().catch(() => undefined); // a render that was stopped, or one bad page: the other pages stay
    return () => { live = false; task?.cancel(); setDrawn(null); setLinks([]); layer?.replaceChildren(); paper.width = 0; paper.height = 0; };
  }, [near, pdf, library, number, scale, words]);

  useEffect(() => {
    if (!drawn) return;
    const wanted = new Map<HTMLElement, Stretch[]>();
    for (const one of found) {
      for (const part of one.parts) {
        const span = drawn[part.piece];
        if (!span) continue;
        const list = wanted.get(span) ?? [];
        list.push({ from: part.from, to: part.to, here: one === here });
        wanted.set(span, list);
      }
    }
    const plain = new Map<HTMLElement, string>();
    for (const [span, stretches] of wanted) {
      const text = span.textContent ?? '';
      plain.set(span, text);
      span.replaceChildren(...cut(text, stretches).map((bit) => {
        if (!bit.mark) return document.createTextNode(bit.text);
        const mark = document.createElement('mark');
        mark.className = bit.mark === 'here' ? 'pdf-found-here' : 'pdf-found';
        mark.textContent = bit.text;
        return mark;
      }));
    }
    return () => { for (const [span, text] of plain) span.textContent = text; };
  }, [drawn, found, here]);

  const shown = size ?? fallback;
  return (
    <div ref={box} data-page={number} className="relative mx-auto shrink-0 bg-white shadow-sm"
      style={{ width: shown.width * scale, height: shown.height * scale, ['--total-scale-factor' as string]: scale }}>
      <canvas ref={canvas} className="size-full" />
      {words && <div ref={text} className="pdf-text" />}
      {links.map((link, index) => <span key={index} data-el="design.docs.pdf.link" title={link.url} className="absolute z-[2] cursor-help" style={{ left: link.left, top: link.top, width: link.width, height: link.height }} />)}
    </div>
  );
}

const NONE: readonly Found[] = [];

export default function PdfDoc({ client, path }: DocViewProps) {
  const t = useWords();
  const [seen, setSeen] = useState<Seen>({ at: 'opening' });
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(1);
  const [strip, setStrip] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly Found[] | null>(null);
  const [at, setAt] = useState(0);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [stripRoot, setStripRoot] = useState<HTMLDivElement | null>(null);
  const [searchStatus, setSearchStatus] = useState<'idle' | 'searching' | 'complete' | 'empty' | 'error'>('idle');

  useEffect(() => {
    let live = true, end: (() => void) | null = null;
    setSeen({ at: 'opening' }); setPage(1); setFound(null); setSearchStatus('idle');
    void (async () => {
      const got = await read(client, path);
      if (!got.ok || !got.blob) { if (live) setSeen({ at: 'no', words: !got.ok && got.reason === 'too-large' ? 'This file is too large to open here.' : !got.ok && got.reason === 'gone' ? 'This file is not there any more.' : 'The file could not be read. Try again.' }); return; }
      const library = await pdfLibrary();
      const task = library.getDocument({ ...PDF_OPTIONS, data: new Uint8Array(await got.blob.arrayBuffer()) });
      end = () => { void task.destroy(); };
      if (!live) { end(); return; }
      const pdf = await task.promise;
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (live) setSeen({ at: 'open', library, pdf, size: { width: first.width, height: first.height } });
    })().catch((error: { name?: string }) => {
      if (live) setSeen({ at: 'no', words: error?.name === 'PasswordException' ? 'This PDF is locked with a password, so it cannot be read here.' : 'This PDF is damaged and cannot be read.' });
    });
    return () => { live = false; end?.(); };
  }, [client, path]);

  useEffect(() => {
    if (!scroller) return;
    const measure = (): void => { if (scroller.clientWidth) setWidth(scroller.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(scroller);
    return () => watch.disconnect();
  }, [scroller]);

  // Fit to the width of the paper; zoom is measured from there.
  const fit = seen.at === 'open' && width ? (width - 16) / seen.size.width : 1;
  const scale = fit * zoom;

  // Two fingers on a phone, or Ctrl+wheel (a pinch on a trackpad). The paper is stretched while the fingers move and drawn anew after.
  useEffect(() => {
    if (!scroller) return;
    const paper = scroller.firstElementChild as HTMLElement | null;
    let apart = 0, ratio = 1;
    const far = (e: TouchEvent): number => Math.hypot(e.touches[0]!.clientX - e.touches[1]!.clientX, e.touches[0]!.clientY - e.touches[1]!.clientY);
    const start = (e: TouchEvent): void => { if (e.touches.length === 2) { apart = far(e); ratio = 1; } };
    const move = (e: TouchEvent): void => {
      if (e.touches.length !== 2 || !apart || !paper) return;
      e.preventDefault();
      ratio = far(e) / apart;
      paper.style.transformOrigin = `${scroller.scrollLeft + scroller.clientWidth / 2}px ${scroller.scrollTop + scroller.clientHeight / 2}px`;
      paper.style.transform = `scale(${ratio})`;
    };
    const finish = (): void => {
      if (!apart) return;
      apart = 0;
      if (paper) paper.style.transform = '';
      setZoom((now) => within(now * ratio));
      ratio = 1;
    };
    const wheel = (e: WheelEvent): void => { if (!e.ctrlKey) return; e.preventDefault(); setZoom((now) => within(now * Math.exp(-e.deltaY / 200))); };
    scroller.addEventListener('touchstart', start, { passive: true });
    scroller.addEventListener('touchmove', move, { passive: false });
    scroller.addEventListener('touchend', finish);
    scroller.addEventListener('touchcancel', finish);
    scroller.addEventListener('wheel', wheel, { passive: false });
    return () => {
      scroller.removeEventListener('touchstart', start); scroller.removeEventListener('touchmove', move);
      scroller.removeEventListener('touchend', finish); scroller.removeEventListener('touchcancel', finish);
      scroller.removeEventListener('wheel', wheel);
    };
  }, [scroller]);

  // The place read stays the same place after a change of size.
  const before = useRef(scale);
  useEffect(() => {
    if (scroller && before.current !== scale) {
      const by = scale / before.current;
      // At the top it stays at the top: the first fit to the width of the window is a change of size too, and a document opens at its first line.
      if (scroller.scrollTop > 0) scroller.scrollTop = (scroller.scrollTop + scroller.clientHeight / 2) * by - scroller.clientHeight / 2;
      scroller.scrollLeft = (scroller.scrollLeft + scroller.clientWidth / 2) * by - scroller.clientWidth / 2;
    }
    before.current = scale;
  }, [scale, scroller]);

  const goPage = useCallback((number: number): void => {
    const element = scroller?.querySelector<HTMLElement>(`[data-page="${number}"]`);
    if (scroller && element) scroller.scrollTop = element.offsetTop - 8;
    setPage(number);
  }, [scroller]);

  const onScroll = (): void => {
    if (!scroller) return;
    const line = scroller.scrollTop + scroller.clientHeight / 3;
    let now = 1;
    for (const element of scroller.querySelectorAll<HTMLElement>('[data-page]')) if (element.offsetTop <= line) now = Number(element.dataset.page);
    setPage(now);
  };

  useEffect(() => {
    if (seen.at !== 'open' || !query.trim()) { setFound(null); setSearchStatus('idle'); return; }
    const controller = new AbortController();
    setFound(null); setSearchStatus('searching');
    void searchPdf(seen.pdf, query, controller.signal).then((result) => {
      if (controller.signal.aborted || result.status === 'cancelled') return;
      setFound(result.hits); setAt(0); setSearchStatus(result.hasText ? 'complete' : 'empty');
    }).catch(() => { if (!controller.signal.aborted) { setFound(null); setSearchStatus('error'); } });
    return () => controller.abort();
  }, [seen, query]);

  const here = found?.[at] ?? null;
  useEffect(() => { if (here) goPage(here.page); }, [here, goPage]);
  const step = (by: number): void => { if (found?.length) setAt((now) => (now + by + found.length) % found.length); };

  if (seen.at === 'opening') return <p className="p-4 text-sm text-muted-foreground">{t('Opening the file…')}</p>;
  if (seen.at === 'no') return <p role="alert" data-el="design.docs.pdf.refused" className="p-4 text-sm text-muted-foreground">{t(seen.words)}</p>;
  const numbers = Array.from({ length: seen.pdf.numPages }, (_, index) => index + 1);
  const tool = 'flex size-11 shrink-0 items-center justify-center rounded-md border-0 bg-transparent hover:bg-muted disabled:opacity-40 sm:size-8';
  return (
    <div data-el="design.docs.pdf" className="relative flex h-full min-h-0" onKeyDown={(event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); setSearching(true); }
    }}>
      <style>{CSS}</style>
      {strip && <div ref={setStripRoot} data-el="design.docs.pdf.strip" className="absolute inset-y-0 left-0 z-20 w-28 shrink-0 space-y-2 overflow-auto border-r border-border bg-muted p-2 sm:static">
        {numbers.map((number) => (
          <button key={number} type="button" aria-label={t('Page {n}', { n: number })} aria-current={number === page ? 'page' : undefined}
            onClick={() => { goPage(number); if (window.matchMedia?.('(max-width: 639px)').matches) setStrip(false); }}
            className={`flex h-auto w-full flex-col items-center gap-1 rounded-md border-2 bg-transparent p-1 text-xs ${number === page ? 'border-primary' : 'border-transparent'}`}>
            <Page library={seen.library} pdf={seen.pdf} number={number} scale={72 / seen.size.width} root={stripRoot} fallback={seen.size} found={NONE} here={null} words={false} />
            {number}
          </button>
        ))}
      </div>}
      <div ref={setScroller} onScroll={onScroll} tabIndex={0} className="min-h-0 min-w-0 flex-1 overflow-auto bg-muted" style={{ touchAction: 'pan-x pan-y' }}>
        <div className="flex w-max min-w-full flex-col gap-2 p-2 pb-20">
          {width > 0 && numbers.map((number) => (
            <Page key={number} library={seen.library} pdf={seen.pdf} number={number} scale={scale} root={scroller} fallback={seen.size}
              found={found ? found.filter((one) => one.page === number) : NONE} here={here} words />
          ))}
        </div>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-2 z-30 flex flex-col items-center gap-2 px-2">
        {searching && <PdfSearchBar query={query} onQuery={setQuery} count={found?.length ?? 0} at={at} status={searchStatus}
          step={step} close={() => { setSearching(false); setQuery(''); }} tool={tool} />}
        <div data-el="design.docs.pdf.tools" className="pointer-events-auto flex items-center gap-1 rounded-lg border border-border bg-card p-1 shadow-md">
          <button type="button" className={tool} aria-label={t('Small pages')} aria-pressed={strip} onClick={() => setStrip(!strip)}><PanelLeft aria-hidden className="size-4" /></button>
          <span data-el="design.docs.pdf.page" className="px-1 text-[13px] tabular-nums">{page} / {seen.pdf.numPages}</span>
          <button type="button" className={tool} aria-label={t('Smaller')} disabled={zoom <= ZOOM_LEAST} onClick={() => setZoom(within(zoom / STEP))}><Minus aria-hidden className="size-4" /></button>
          <button type="button" data-el="design.docs.pdf.fit" title={t('Fit to width')} onClick={() => setZoom(1)} className="h-11 shrink-0 rounded-md border-0 bg-transparent px-1 text-[13px] tabular-nums hover:bg-muted sm:h-8">{Math.round(zoom * 100)}%</button>
          <button type="button" className={tool} aria-label={t('Larger')} disabled={zoom >= ZOOM_MOST} onClick={() => setZoom(within(zoom * STEP))}><Plus aria-hidden className="size-4" /></button>
          <button type="button" className={tool} aria-label={t('Find in this file')} aria-pressed={searching} onClick={() => setSearching(!searching)}><Search aria-hidden className="size-4" /></button>
        </div>
      </div>
    </div>
  );
}
