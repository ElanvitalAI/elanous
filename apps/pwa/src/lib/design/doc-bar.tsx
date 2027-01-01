'use client';

// The line of the tabs has one place at its right for the open document: its state and its own buttons. A viewer puts them there with
// <DocBar>, so that no document takes a second line for them.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, Lock } from 'lucide-react';
import { useWords } from '@/lib/screen-words';

/** The place in the tab line; null for a document that is not the one looked at. */
export const DocBarPlace = createContext<HTMLElement | null>(null);

/** The one main button of a document in that place. */
export const DOC_BAR_MAIN = 'h-8 shrink-0 rounded-md bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-40 max-sm:h-11';

export function DocBar({ children }: { readonly children: ReactNode }) {
  const place = useContext(DocBarPlace);
  return place ? createPortal(children, place) : null;
}

/** Who may only look sees it without pressing anything: on a phone a lock beside the name, which leaves the name its room; else the words. */
export function DocReadOnly() {
  const t = useWords();
  return (
    <span data-el="design.docs.read-only" title={t('Read only')} className="text-xs text-muted-foreground max-sm:order-first">
      <Lock aria-hidden className="size-4 sm:hidden" /><span className="max-sm:sr-only">{t('Read only')}</span>
    </span>
  );
}

/** What is not needed all the time. On a phone it stands behind one «…» button, so that the name of the document has the line; else it stands in the line.
 *  A press closes the list, except on a button that says afterwards how it went (data-says-more). */
export function DocBarMore({ children }: { readonly children: ReactNode }) {
  const t = useWords(), [open, setOpen] = useState(false), here = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event): void => { if (!here.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div ref={here} className="relative sm:contents">
      <button type="button" data-el="design.docs.more" aria-label={t('More for this document')} aria-expanded={open} onClick={() => setOpen((was) => !was)}
        className="flex size-11 items-center justify-center rounded-md border-0 bg-transparent p-0 sm:hidden"><Ellipsis aria-hidden className="size-5" /></button>
      <div data-el="design.docs.more-list" onClick={(event) => { if ((event.target as Element).closest('button:not([data-says-more])')) setOpen(false); }}
        className={`sm:contents max-sm:absolute max-sm:right-0 max-sm:top-full max-sm:z-30 max-sm:w-60 max-sm:flex-col max-sm:items-stretch max-sm:gap-1 max-sm:rounded-lg max-sm:border max-sm:border-border max-sm:bg-card max-sm:p-2 max-sm:shadow-lg max-sm:[&>button]:justify-start max-sm:[&>button]:px-3 max-sm:[&>button]:text-left max-sm:[&>button]:text-base max-sm:[&>select]:h-11 max-sm:[&>select]:w-full max-sm:[&>select]:max-w-none ${open ? 'max-sm:flex' : 'max-sm:hidden'}`}>
        {children}
      </div>
    </div>
  );
}
