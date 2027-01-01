'use client';

import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useWords } from '@/lib/screen-words';

export default function PdfSearchBar({ query, onQuery, count, at, status, step, close, tool }: {
  readonly query: string; readonly onQuery: (value: string) => void;
  readonly count: number; readonly at: number; readonly status: 'idle' | 'searching' | 'complete' | 'empty' | 'error';
  readonly step: (by: number) => void; readonly close: () => void; readonly tool: string;
}) {
  const t = useWords();
  const message = status === 'empty' ? t('This PDF has no text.') : status === 'searching' ? t('Searching…')
    : status === 'error' ? t('Could not search this PDF.') : status === 'complete' ? `${count ? at + 1 : 0}/${count}` : '';
  return <div data-el="design.docs.pdf.search" className="pointer-events-auto flex w-full max-w-sm items-center gap-1 rounded-lg border border-border bg-card p-1 shadow-md">
    <input type="search" autoFocus value={query} aria-label={t('Find in this file')} placeholder={t('Find in this file')} className="min-w-0 flex-1"
      onChange={(event) => onQuery(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); step(event.shiftKey ? -1 : 1); } if (event.key === 'Escape') close(); }} />
    <span data-el="design.docs.pdf.count" className="shrink-0 px-1 text-xs tabular-nums text-muted-foreground" aria-live="polite">{message}</span>
    <button type="button" className={tool} aria-label={t('Previous place')} disabled={!count} onClick={() => step(-1)}><ChevronUp aria-hidden className="size-4" /></button>
    <button type="button" className={tool} aria-label={t('Next place')} disabled={!count} onClick={() => step(1)}><ChevronDown aria-hidden className="size-4" /></button>
    <button type="button" className={tool} aria-label={t('Close search')} onClick={close}><X aria-hidden className="size-4" /></button>
  </div>;
}
