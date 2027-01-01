'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { useWords } from '@/lib/screen-words';

type Place = { x: number; y: number } | { beside: string };
type Draft = { place: Place; left: number; top: number };

const NAME_KEY = 'elanous.docs.sticky.name';
function nameKept(): string { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } }
function keepName(name: string): void { try { localStorage.setItem(NAME_KEY, name); } catch { /* asked again next time */ } }

/**
 * N, or the board's menu, puts a small note field over the drawing; a finished note becomes part of the drawing. Nothing stands on the screen until
 * then, and a double click stays what the drawing package makes of it. Who writes is asked in the field for the first note and kept on this device.
 */
export function StickyCanvas({ children, point, add, disabled, onDraft, starter }: {
  children: ReactNode;
  onDraft: (dirty: boolean) => void;
  point: (x: number, y: number) => { x: number; y: number } | null;
  add: (texts: readonly string[], author: string, place: Place) => { id: string; width: number };
  disabled: boolean;
  /** Filled here: what the board's menu calls for a new note. */
  starter: MutableRefObject<(() => void) | null>;
}) {
  const t = useWords();
  const [author, setAuthor] = useState(nameKept), [text, setText] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null), [error, setError] = useState(false);
  const surface = useRef<HTMLDivElement>(null), name = useRef<HTMLInputElement>(null), words = useRef<HTMLTextAreaElement>(null);

  const start = (): void => {
    const bounds = surface.current?.getBoundingClientRect();
    if (disabled || draft || !bounds) return;
    const left = bounds.width / 2, top = bounds.height / 2, place = point(bounds.left + left, bounds.top + top);
    if (!place) return;
    setText(''); setError(false); setDraft({ place, left, top });
  };
  useEffect(() => { starter.current = start; return () => { starter.current = null; }; });
  const open = draft !== null;
  const was = useRef(false);
  // The menu gives the focus back to its button as it closes, so the field takes it a moment later. Afterwards the drawing has the keys again: N, N, N.
  useEffect(() => {
    if (!open && !was.current) return;
    was.current = open;
    const soon = setTimeout(() => { (open ? (author.trim() ? words : name).current : surface.current?.querySelector<HTMLElement>('.excalidraw'))?.focus(); }, 0);
    return () => { clearTimeout(soon); };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only as the field opens or closes
  }, [open]);

  const close = (): void => { setDraft(null); setText(''); setError(false); onDraft(false); };
  const put = (texts: readonly string[], place: Place): { id: string; width: number } => {
    const made = add(texts, author.trim(), place);
    keepName(author.trim()); setText(''); setError(false); onDraft(false);
    return made;
  };
  const finish = (next: boolean): void => {
    if (!draft) return;
    if (!text.trim()) { if (!next) close(); return; }
    if (!author.trim()) { name.current?.focus(); return; }
    try {
      const made = put([text], draft.place);
      setDraft(next ? { place: { beside: made.id }, left: draft.left + made.width, top: draft.top } : null);
    } catch { setError(true); }
  };
  const keys = (event: KeyboardEvent<HTMLElement>, enter: () => void): void => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); enter(); }
  };

  return <div ref={surface} data-el="design.docs.board.canvas" className="relative min-h-0 flex-1" onKeyDownCapture={event => {
    // By the key's place too: with the Korean keyboard on, the same key says «ㅜ».
    if (disabled || draft || (event.key.toLowerCase() !== 'n' && event.code !== 'KeyN') || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
    event.preventDefault(); event.stopPropagation(); start();
  }}>
    {children}
    {draft && <div data-el="design.docs.board.note" className="absolute z-20 flex w-52 flex-col gap-1 rounded-lg bg-yellow-100 p-2 text-sm text-neutral-900 shadow-lg"
      style={{ left: `clamp(0px, ${draft.left}px, calc(100% - 13.5rem))`, top: `clamp(0px, ${draft.top}px, calc(100% - 11rem))` }}>
      <input ref={name} aria-label={t('Your name')} placeholder={t('Your name')} value={author} onChange={event => setAuthor(event.target.value)}
        onKeyDown={event => keys(event, () => { if (!author.trim()) return; if (text.trim()) finish(false); else words.current?.focus(); })}
        className="w-full rounded border border-yellow-300 bg-transparent px-2 py-1 text-xs max-sm:text-base placeholder:text-neutral-500" />
      <textarea ref={words} aria-label={t('Note words')} placeholder={t('Note words')} value={text} onChange={event => { setText(event.target.value); onDraft(!!event.target.value); }} onPaste={event => {
        const pasted = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
        if (!pasted.includes('\n')) return;
        const input = event.currentTarget;
        const combined = text.slice(0, input.selectionStart) + pasted + text.slice(input.selectionEnd);
        const lines = combined.split('\n').filter(line => line.trim());
        if (!lines.length) return;
        event.preventDefault(); event.stopPropagation();
        if (!author.trim()) { setText(combined); onDraft(true); name.current?.focus(); return; }
        try { put(lines, draft.place); setDraft(null); } catch { setText(combined); setError(true); onDraft(true); }
      }} onKeyDown={event => {
        if (event.key === 'Tab' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); finish(true); return; }
        keys(event, () => finish(false));
      }} className="min-h-24 w-full resize-y bg-transparent p-1 outline-none max-sm:text-base placeholder:text-neutral-500" />
      {error && <p role="alert" className="text-xs">{t('The note could not be put on the board. Try again.')}</p>}
    </div>}
  </div>;
}
