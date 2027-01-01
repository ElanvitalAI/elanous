'use client';

// DOCS-PHONE-MARK-WITH-A-FINGER — circle a place of a document and say what is meant. The button stands in the document's own bar; a mark goes
// along with the line or the page it was drawn on, and a press on it shows its words.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { EditorView } from '@codemirror/view';
import { MessageCircle, PenLine } from 'lucide-react';
import { DocBar } from '@/lib/design/doc-bar';
import type { DocKind, DocsClient } from '@/lib/design/design-docs-client';
import { boxOf, canBeMarked, drawnLine, finishFingerNote, lineAnchor, loadFingerNotes, middleOf, pageAnchor, pagesOf, saveFingerNote, strokeAt, strokeIn, type FingerAnchor, type FingerNote, type FingerPoint, type FingerStroke } from '@/lib/design/finger-mark';
import { useWords } from '@/lib/screen-words';

interface Props { readonly client: DocsClient; readonly path: string; readonly kind: DocKind; readonly children: ReactNode }
interface Draft { readonly anchor: FingerAnchor; readonly stroke: FingerStroke }
interface Placed { readonly id: string; readonly points: readonly FingerPoint[] }
/** What of the document shows, and where the marks are, seen from the surface. */
interface Seen { readonly clip: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }; readonly marks: readonly Placed[]; readonly gone: readonly string[] }

const DRAFT = 'draft';
const LINE = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
/** A line of Markdown as it reads: without the marks for bold, links and lists. */
const plainLine = (line: string): string => line.replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/u, '').replace(/\*\*|__|[*`]/gu, '').trim();
const points = (line: readonly FingerPoint[]): string => line.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

export function FingerMark({ kind, ...rest }: Props) {
  // A page at a link, or alone at its address, may neither read nor write notes: there is no button that could only fail.
  return canBeMarked(kind) && !rest.client.lookOnly && !rest.client.alone ? <Marked kind={kind} {...rest} /> : <>{rest.children}</>;
}

function Marked({ client, path, kind, children }: Props) {
  const t = useWords();
  const surface = useRef<HTMLDivElement>(null), finder = useRef<((dom: HTMLElement) => EditorView | null) | null>(null);
  const [notes, setNotes] = useState<readonly FingerNote[]>([]), [marking, setMarking] = useState(false), [line, setLine] = useState<readonly FingerPoint[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null), [text, setText] = useState(''), [said, setSaid] = useState(''), [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null), [seen, setSeen] = useState<Seen | null>(null);

  useEffect(() => {
    let here = true;
    void loadFingerNotes(client, path).then((found) => { if (here) setNotes(found); });
    return () => { here = false; };
  }, [client, path]);

  const textView = useCallback((): EditorView | null => {
    const dom = surface.current?.querySelector<HTMLElement>('.cm-editor');
    return dom && finder.current ? finder.current(dom) : null;
  }, []);
  const measure = useCallback((): void => {
    const on = surface.current;
    if (!on) return;
    const from = on.getBoundingClientRect(), view = textView(), shown = (view?.scrollDOM ?? pagesOf(on)[0]?.parentElement?.parentElement)?.getBoundingClientRect();
    if (!shown || (kind === 'markdown' && !view)) return;
    const marks: Placed[] = [], gone: string[] = [];
    for (const one of [...notes, ...(draft ? [{ id: DRAFT, ...draft }] : [])]) {
      const box = one.stroke && boxOf(one.anchor, on, view);
      if (box) marks.push({ id: one.id, points: strokeAt(one.stroke!, box, from) }); else gone.push(one.id);
    }
    setSeen({ clip: { x: shown.left - from.left, y: shown.top - from.top, w: shown.width, h: shown.height }, marks, gone });
  }, [notes, draft, kind, textView]);

  // The editor comes later than this frame, scrolls by itself and grows while it is read: look again each time.
  const needed = marking || notes.length > 0;
  useEffect(() => {
    if (!needed || kind !== 'markdown' || finder.current) return;
    let here = true;
    void import('@codemirror/view').then(({ EditorView: found }) => { if (here) { finder.current = (dom) => found.findFromDOM(dom); measure(); } });
    return () => { here = false; };
  }, [needed, kind, measure]);
  useLayoutEffect(() => {
    const on = surface.current;
    if (!needed || !on) return;
    let frame = 0;
    const look = (): void => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    look();
    on.addEventListener('scroll', look, true);
    const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(look), change = typeof MutationObserver === 'undefined' ? null : new MutationObserver(look);
    const inside = on.firstElementChild;
    size?.observe(on);
    if (inside) { size?.observe(inside); change?.observe(inside, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style'] }); }
    return () => { cancelAnimationFrame(frame); on.removeEventListener('scroll', look, true); size?.disconnect(); change?.disconnect(); };
  }, [needed, measure]);

  const stop = (): void => { setMarking(false); setLine([]); setDraft(null); setText(''); setSaid(''); };
  const at = (event: PointerEvent): FingerPoint => ({ x: event.clientX, y: event.clientY });
  const begin = (event: PointerEvent<SVGSVGElement>): void => {
    if (!event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setLine([at(event)]); setDraft(null); setSaid('');
  };
  const move = (event: PointerEvent<SVGSVGElement>): void => { if (event.currentTarget.hasPointerCapture(event.pointerId)) { const p = at(event); setLine((old) => [...old, p]); } };
  const finish = (event: PointerEvent<SVGSVGElement>): void => {
    const on = surface.current;
    if (!on || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const drawn = drawnLine([...line, at(event)]), middle = middleOf(drawn), view = textView();
    setLine([]);
    const anchor = kind === 'pdf' ? pageAnchor(on, middle.x, middle.y) : view && lineAnchor(view, middle.y), box = anchor && boxOf(anchor, on, view);
    if (anchor && box) setDraft({ anchor, stroke: strokeIn(drawn, box) }); else setSaid('There is nothing here that a mark can hold on to.');
  };
  const keep = async (): Promise<void> => {
    if (!draft || !text.trim()) return;
    setBusy(true); setSaid('');
    const kept = await saveFingerNote(client, path, text.trim(), draft.anchor, draft.stroke);
    setBusy(false);
    if (typeof kept === 'string') { setSaid(kept === 'anchor-not-found' ? 'This line is not in the saved file yet. Save the document, then keep the note.' : 'The note could not be kept. Try again.'); return; }
    setNotes((old) => [...old, kept]); stop();
  };
  const done = async (note: FingerNote): Promise<void> => {
    setBusy(true); setSaid('');
    const ok = await finishFingerNote(client, note);
    setBusy(false);
    if (ok) { setNotes((old) => old.filter((one) => one.id !== note.id)); setOpen(null); } else setSaid('The note could not be changed. Try again.');
  };

  const from = surface.current?.getBoundingClientRect(), shown = notes.find((note) => note.id === open), clip = seen?.clip;
  const marks = seen?.marks.filter((mark) => (mark.id === DRAFT ? draft !== null : notes.some((note) => note.id === mark.id))) ?? []; // one that was just finished is not measured again
  const inside = (p: FingerPoint): boolean => !!clip && p.x >= clip.x && p.x <= clip.x + clip.w && p.y >= clip.y && p.y <= clip.y + clip.h;
  /** A mark in the lower half is not covered by its own card. */
  const low = (id: string | null): boolean => { const mark = marks.find((one) => one.id === id); return !!mark && !!clip && middleOf(mark.points).y > clip.y + clip.h / 2; };
  const card = (id: string | null): string => `${low(id) ? 'top-3' : 'bottom-3'} absolute right-3 z-40 w-80 max-w-[calc(100%-24px)] space-y-2 rounded-lg border border-border bg-card p-3 text-sm shadow-lg max-sm:left-3 max-sm:w-auto`;
  const main = 'h-8 rounded-md bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-40 max-sm:h-11', quiet = 'h-8 rounded-md border-0 bg-transparent px-2 text-[13px] hover:bg-muted max-sm:h-11';
  return (
    <div ref={surface} data-finger-mark-surface={path} className="relative min-h-0 flex-1" onKeyDown={(event) => { if (event.key === 'Escape' && (marking || open)) { event.stopPropagation(); stop(); setOpen(null); } }}>
      <div className="h-full overflow-auto">{children}</div>
      <DocBar>
        <button type="button" data-finger-mark-start="true" aria-pressed={marking} aria-label={t('Mark a place')} title={t('Mark a place')} onClick={() => { if (marking) stop(); else { setOpen(null); setMarking(true); } }}
          className="flex size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground max-sm:size-11"><PenLine aria-hidden className="size-4" /></button>
      </DocBar>
      {clip && marks.length > 0 && <svg data-finger-mark-notes="saved" aria-hidden className="pointer-events-none absolute z-20 text-destructive" style={{ left: clip.x, top: clip.y, width: clip.w, height: clip.h }} viewBox={`${clip.x} ${clip.y} ${clip.w} ${clip.h}`}>
        {marks.map((mark) => <polyline key={mark.id} data-finger-note-id={mark.id} points={points(mark.points)} strokeWidth={2.5} {...LINE} />)}
      </svg>}
      {!marking && notes.map((note) => {
        const mark = seen?.marks.find((one) => one.id === note.id), lost = seen?.gone.indexOf(note.id) ?? -1;
        const p = mark ? { x: Math.max(...mark.points.map((one) => one.x)), y: Math.min(...mark.points.map((one) => one.y)) } : null;
        if (!clip || (p ? !inside(p) : lost < 0)) return null;
        const size = 28; // not-policy: a small round button; on a phone its edge is pressed too
        return <button key={note.id} type="button" data-finger-note-open={note.id} aria-label={t('Note: {text}', { text: note.text })} title={note.text} onClick={() => { setSaid(''); setOpen(open === note.id ? null : note.id); }}
          className="absolute z-30 flex size-7 items-center justify-center rounded-full border-0 bg-destructive p-0 text-background shadow-sm before:absolute before:-inset-2"
          style={p ? { left: Math.min(p.x, clip.x + clip.w - size - 4), top: Math.max(clip.y, p.y - size) } : { left: clip.x + clip.w - size - 4, top: clip.y + 8 + lost * (size + 12) }}><MessageCircle aria-hidden className="size-4" /></button>;
      })}
      {marking && <svg data-finger-mark-canvas="true" aria-label={t('Circle the place you mean.')} className="absolute inset-0 z-30 size-full cursor-crosshair touch-none text-destructive" onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={() => setLine([])}>
        {from && line.length > 1 && <polyline points={points(line.map((p) => ({ x: p.x - from.left, y: p.y - from.top })))} strokeWidth={3} {...LINE} />}
      </svg>}
      {marking && !draft && <p role="status" className="pointer-events-none absolute inset-x-3 bottom-3 z-40 mx-auto w-fit rounded-md border border-border bg-card px-3 py-2 text-sm shadow-md">{t(said || 'Circle the place you mean.')}</p>}
      {marking && draft && <div data-finger-mark-composer="true" className={card(DRAFT)}>
        <p className="line-clamp-2 text-xs text-muted-foreground">{draft.anchor.kind === 'quote' ? `«${plainLine(draft.anchor.quote)}»` : draft.anchor.kind === 'page-area' ? t('Page {n}', { n: draft.anchor.page }) : ''}</p>
        <textarea autoFocus rows={3} value={text} onChange={(event) => setText(event.target.value)} aria-label={t('What do you mean?')} placeholder={t('What do you mean?')} data-finger-mark-text="true" className="w-full rounded-md border border-border bg-background px-2 py-1 text-sm max-sm:text-base" />
        {said && <p role="alert" className="text-destructive">{t(said)}</p>}
        <div className="flex justify-end gap-1"><button type="button" onClick={stop} className={quiet}>{t('Cancel')}</button>
          <button type="button" disabled={busy || !text.trim()} onClick={() => void keep()} data-finger-mark-save="true" className={main}>{t(busy ? 'Saving…' : 'Keep the note')}</button></div>
      </div>}
      {!marking && shown && <div data-finger-note-card="true" className={card(shown.id)}>
        {seen?.gone.includes(shown.id) && <p className="text-xs text-muted-foreground">{t('The line this note was about is not in the document any more.')}</p>}
        <p className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{shown.text}</p>
        {said && <p role="alert" className="text-destructive">{t(said)}</p>}
        <div className="flex justify-end gap-1"><button type="button" disabled={busy} onClick={() => void done(shown)} data-finger-note-done="true" title={t('The note goes away')} className={quiet}>{t('Done')}</button>
          <button type="button" onClick={() => setOpen(null)} className={main}>{t('Close')}</button></div>
      </div>}
    </div>
  );
}
