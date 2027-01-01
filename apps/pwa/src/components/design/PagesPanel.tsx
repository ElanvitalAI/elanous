'use client';

/** The pages of one document, above its layers: open, add, rename (press twice), take out. */
import { useEffect, useState, type ReactNode } from 'react';
import { FileText, Plus, X } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import type { CanvasOp } from '../../../../../src/design/canvas-ops';
import type { DesignBoard } from '../../../../../src/design/design-model';

/** A name that turns into a field when it is pressed twice. */
export function OwnName({ name, label, onKeep, className = '', ask = 0, resting }: { /** What stands there while nobody renames, such as a link that opens it. */ readonly resting?: ReactNode; readonly name: string; readonly label: string; readonly onKeep: (name: string) => void; readonly className?: string; /** Counts up when a menu asks for the field. */ readonly ask?: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it is asked for, not when the name changes
  useEffect(() => { if (ask > 0) setDraft(name); }, [ask]);
  const keep = (): void => { const next = draft?.trim(); setDraft(null); if (next && next !== name) onKeep(next); };
  if (draft === null && resting) return <>{resting}</>;
  if (draft === null) return <span title={label} onDoubleClick={() => setDraft(name)} className={`block truncate ${className}`}>{name}</span>;
  return <input autoFocus aria-label={label} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={keep} onClick={(event) => event.stopPropagation()}
    onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Enter') keep(); else if (event.key === 'Escape') setDraft(null); }} className="w-full min-w-0 rounded border border-border bg-background px-1" />;
}

export function pagesOf(board: DesignBoard, first: string): ReadonlyArray<{ readonly id: string; readonly title: string }> {
  return (board.pages ?? [{ id: 'default', title: 'Page 1' }]).map((p) => (p.title === 'Page 1' ? { ...p, title: first } : p));
}

export function PagesPanel({ board, page, onOpen, send }: { readonly board: DesignBoard; readonly page: string; readonly onOpen: (id: string) => void; readonly send: (ops: readonly CanvasOp[]) => readonly string[] }) {
  const t = useWords(), pages = pagesOf(board, t('Page {n}', { n: 1 }));
  const add = (): void => {
    let n = pages.length + 1;
    while (pages.some((p) => p.title === t('Page {n}', { n }))) n += 1;
    const made = send([{ op: 'add-page', id: `page-${Date.now().toString(36)}`, title: t('Page {n}', { n }) }]);
    if (made[0]) onOpen(made[0]);
  };
  return (
    <section data-el="design.studio.pages" aria-label={t('Pages')} className="mb-2 border-b border-border pb-2">
      <div className="flex items-center px-2 py-1 text-xs text-muted-foreground"><span className="flex-1">{t('Pages')}</span>
        <button type="button" data-el="design.studio.page-add" title={t('Add a page')} aria-label={t('Add a page')} onClick={add} className="rounded p-0.5 hover:bg-accent"><Plus className="h-3.5 w-3.5" /></button></div>
      <ul>{pages.map((p) => (
        <li key={p.id} className={`group flex items-center rounded-md pr-1 ${p.id === page ? 'bg-accent font-medium' : 'hover:bg-accent/50'}`}>
          <div role="button" tabIndex={0} data-el="design.studio.page" data-page-id={p.id} aria-current={p.id === page ? 'page' : undefined} onClick={() => { if (p.id !== page) onOpen(p.id); }} onKeyDown={(event) => { if (event.key === 'Enter' && p.id !== page) onOpen(p.id); }} className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left">
            <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /><OwnName name={p.title} label={t('Press twice to rename')} onKeep={(title) => send([{ op: 'set-page', page: p.id, title }])} className="min-w-0 flex-1" /></div>
          {pages.length > 1 && <button type="button" title={t('Take this page out (its frames stay)')} aria-label={t('Take this page out (its frames stay)')} onClick={() => send([{ op: 'remove-page', page: p.id }])} className="p-1 opacity-0 focus:opacity-100 group-hover:opacity-100"><X className="h-3 w-3" /></button>}
        </li>))}</ul>
    </section>
  );
}
