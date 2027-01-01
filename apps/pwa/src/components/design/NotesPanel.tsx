'use client';

/** DESIGN-NOTES-ON-THE-DRAWING — the notes of this page: write one on what is chosen, go to it, finish it, or let the assistant do it. */
import { useEffect, useRef, useState } from 'react';
import { Check, LoaderCircle, RotateCcw, Trash2, X } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import type { DesignFrame, DesignLayerNote } from '../../../../../src/design/design-model';
import { placeOf } from '../../../../../src/design/drawing-notes';

/** A numbered mark at the corner of what the note is about, the same size at every zoom. */
export function NotePin({ n, x, y, zoom, on, text, onOpen }: { readonly n: number; readonly x: number; readonly y: number; readonly zoom: number; readonly on: boolean; readonly text: string; readonly onOpen: () => void }) {
  const t = useWords();
  return (
    <button type="button" data-el="design.studio.note-pin" title={text} aria-label={t('Note {n}: {text}', { n, text })} onPointerDown={(event) => event.stopPropagation()} onClick={onOpen}
      style={{ position: 'absolute', left: x, top: y, transformOrigin: '0 0', transform: `scale(${1 / zoom}) translate(-50%, -50%)` }}
      className={`grid h-6 min-w-6 place-items-center rounded-full border-2 border-background bg-primary px-1 text-[11px] font-semibold tabular-nums text-primary-foreground shadow-sm ${on ? 'ring-2 ring-primary' : ''}`}>{n}</button>
  );
}

/** What the assistant does, or did, for one note. */
export interface NoteWork { readonly note: string; readonly at: 'doing' | 'done' | 'left'; readonly says?: string }

export function NotesPanel({ frames, notes, target, open, busy, work, onUndo, onAdd, onGo, onDone, onRemove, onAsk, onClose }: {
  readonly frames: readonly DesignFrame[]; readonly notes: readonly DesignLayerNote[];
  /** The name of what a new note will be about. */ readonly target?: string;
  /** The note whose mark was pressed. */ readonly open?: string; readonly busy: boolean;
  readonly work?: NoteWork; /** Takes back what the assistant drew for the note; left out when something else was changed since. */ readonly onUndo?: () => void;
  readonly onAdd: (text: string) => void; readonly onGo: (note: DesignLayerNote) => void; readonly onDone: (note: DesignLayerNote, done: boolean) => void;
  readonly onRemove: (note: DesignLayerNote) => void; readonly onAsk: (note: DesignLayerNote) => void; readonly onClose: () => void;
}) {
  const t = useWords(), field = useRef<HTMLTextAreaElement | null>(null), [past, setPast] = useState(false), marked = useRef<HTMLLIElement | null>(null);
  const now = notes.filter((n) => n.status === 'open'), done = notes.filter((n) => n.status === 'done');
  useEffect(() => { marked.current?.scrollIntoView?.({ block: 'nearest' }); }, [open]);
  const keep = (): void => { const text = field.current?.value.trim(); if (target === undefined || !text) return; onAdd(text); field.current!.value = ''; };
  const about = (note: DesignLayerNote): string => { const at = placeOf(frames, note); return at ? (at.layer ? `${at.layer.name} · ${at.frame.title}` : at.frame.title) : t('What it was about is gone.'); };
  const small = 'rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground';
  const row = (note: DesignLayerNote, n?: number) => (
    <li key={note.id} ref={note.id === open ? marked : undefined} data-el="design.studio.note" data-note-id={note.id} className={`rounded-md px-2 py-1.5 ${note.id === open ? 'bg-accent' : 'hover:bg-accent/50'}`}>
      <button type="button" onClick={() => onGo(note)} className="flex w-full items-start gap-2 text-left">
        {n !== undefined && <span className="mt-0.5 grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1 text-[11px] font-semibold tabular-nums text-primary-foreground">{n}</span>}
        <span className="min-w-0 flex-1"><span className={`block whitespace-pre-wrap break-words ${n === undefined ? 'text-muted-foreground line-through' : ''}`}>{note.text}</span><span className="block truncate text-xs text-muted-foreground">{about(note)}</span></span></button>
      {work?.note === note.id && n !== undefined && (work.at === 'doing'
        ? <p role="status" data-el="design.studio.note.doing" className="mt-1 flex items-center gap-1.5 pl-7 text-xs"><LoaderCircle className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />{t('Working…')}</p>
        : work.at === 'left' && <p role="status" data-el="design.studio.note.left" className="mt-1 pl-7 text-xs">{t('The drawing did not change.')} {work.says}</p>)}
      <div className="mt-0.5 flex items-center justify-end gap-0.5">
        {n !== undefined && placeOf(frames, note) && <button type="button" data-el="design.studio.note.ask" disabled={busy} onClick={() => onAsk(note)} className="mr-1 rounded-md border border-border bg-background px-2 py-0.5 text-xs hover:bg-accent disabled:opacity-40">{t('Let the assistant do it')}</button>}
        {n !== undefined
          ? <button type="button" data-el="design.studio.note.done" title={t('Done')} aria-label={t('Done')} onClick={() => onDone(note, true)} className={small}><Check className="h-4 w-4" /></button>
          : <button type="button" data-el="design.studio.note.again" title={t('Not done yet')} aria-label={t('Not done yet')} onClick={() => onDone(note, false)} className={small}><RotateCcw className="h-4 w-4" /></button>}
        <button type="button" data-el="design.studio.note.remove" title={t('Delete')} aria-label={t('Delete')} onClick={() => onRemove(note)} className={small}><Trash2 className="h-4 w-4" /></button>
      </div>
    </li>
  );
  return (
    <section data-el="design.studio.notes" aria-label={t('Notes')} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-3 py-2"><h2 className="flex-1 text-sm font-semibold">{t('Notes')}</h2>
        <button type="button" title={t('Close the notes')} aria-label={t('Close the notes')} onClick={onClose} className="rounded-md p-1 hover:bg-accent"><X className="h-4 w-4" /></button></div>
      <form className="flex items-end gap-2 px-3 pb-2" onSubmit={(event) => { event.preventDefault(); keep(); }}>
        <textarea ref={field} data-el="design.studio.note.text" aria-label={t('Write a note')} rows={2} disabled={target === undefined}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); keep(); } }}
          placeholder={target === undefined ? t('Choose what the note is about') : t('A note on “{name}”', { name: target })} className="min-w-0 flex-1 resize-none rounded-lg border border-border bg-background p-2" />
        <button type="submit" disabled={target === undefined} className="rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-40">{t('Add')}</button>
      </form>
      <div className="min-h-0 flex-1 overflow-auto px-1 pb-3">
        {work?.at === 'done' && done.some((n) => n.id === work.note) && <div role="status" data-el="design.studio.note.did" className="mb-1 flex items-start gap-2 rounded-md bg-accent px-2 py-1.5"><Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p className="min-w-0 flex-1"><span className="block truncate">{done.find((n) => n.id === work.note)!.text}</span><span className="block text-xs text-muted-foreground">{work.says}</span></p>
          {onUndo && <button type="button" data-el="design.studio.note.undo" onClick={onUndo} className="shrink-0 rounded-md border border-border bg-background px-2 py-0.5 text-xs hover:bg-accent">{t('Undo')}</button>}</div>}
        {now.length === 0 && <p className="px-2 text-muted-foreground">{t('No open notes on this page.')}</p>}
        <ul className="space-y-0.5">{now.map((note, i) => row(note, i + 1))}</ul>
        {done.length > 0 && <button type="button" aria-expanded={past} onClick={() => setPast(!past)} className="mt-2 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent">{t('Done')} {done.length}</button>}
        {past && <ul className="space-y-0.5">{done.map((note) => row(note))}</ul>}
      </div>
    </section>
  );
}
