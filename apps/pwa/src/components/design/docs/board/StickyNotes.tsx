'use client';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import type { DocViewProps } from '@/lib/design/design-docs-client';
import { addSticky, listStickies, recolourStickies, STICKY_COLOURS } from '@/lib/design/board-sticky';
const ExcalidrawDoc = lazy(() => import('../ExcalidrawDoc'));

type Note = Awaited<ReturnType<typeof listStickies>>[number];

/** The note list and drawing editor never write the same open board at once. */
export default function StickyNotes(props: DocViewProps) {
  return <BoardNotes key={props.path} {...props} />;
}

function BoardNotes(props: DocViewProps) {
  const { client, path, onDirty } = props;
  const t = useWords();
  const [editor, setEditor] = useState(false);
  const [notes, setNotes] = useState<readonly Note[] | null>(null);
  const [text, setText] = useState(''), [author, setAuthor] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [showAuthors, setShowAuthors] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null), working = useRef(false);
  const reload = useCallback(async () => { setNotes(await listStickies(client, path)); }, [client, path]);
  useEffect(() => { let live = true; listStickies(client, path).then(value => { if (live) setNotes(value); }).catch(() => { if (live) setError(true); }); return () => { live = false; }; }, [client, path]);
  useEffect(() => { if (!editor) onDirty(!!text); }, [editor, onDirty, text]);
  const perform = async (action: () => Promise<void>) => {
    if (working.current) return;
    working.current = true; setBusy(true); setError(false);
    try { await action(); await reload(); } catch { setError(true); }
    finally { working.current = false; setBusy(false); }
  };
  if (editor) return <Suspense fallback={<p>{t('Opening the file…')}</p>}><ExcalidrawDoc {...props} /></Suspense>;
  const add = () => void perform(async () => { await addSticky(client, path, text, author); setText(''); input.current?.focus(); });
  return <div className="flex h-full min-h-0 flex-col gap-3 p-4" data-el="design.docs.board.notes" onKeyDown={event => {
    if (event.key.toLowerCase() === 'n' && !event.metaKey && !event.ctrlKey && !event.altKey && event.target === event.currentTarget && !client.lookOnly) { event.preventDefault(); input.current?.focus(); }
  }} tabIndex={-1}>
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="text-base font-semibold">{t('Board notes')}</h2>
      <button type="button" disabled={busy || !!text} onClick={() => setEditor(true)}>{t('Open drawing editor')}</button>
      <label><input type="checkbox" checked={showAuthors} onChange={event => setShowAuthors(event.target.checked)} /> {t('Show authors')}</label>
    </div>
    {error && <div role="alert">{t('The board could not be saved or read. Try again.')} <button type="button" disabled={busy} onClick={() => void perform(async () => {})}>{t('Read again')}</button></div>}
    {notes === null ? <p>{t('Opening the file…')}</p> : <div className="flex flex-wrap items-start gap-3 overflow-auto" onDoubleClick={() => { if (!client.lookOnly) input.current?.focus(); }}>
      {notes.map(note => <label key={note.id} className="flex min-w-40 flex-col gap-2 rounded-lg p-3" style={{ backgroundColor: note.colour }}>
        {!client.lookOnly && <input type="checkbox" checked={selected.has(note.id)} aria-label={t('Select note')} onChange={event => setSelected(old => { const next = new Set(old); if (event.target.checked) next.add(note.id); else next.delete(note.id); return next; })} />}
        <span className="whitespace-pre-wrap break-words">{note.text}</span>
        {showAuthors && <span className="text-xs">{note.by}</span>}
      </label>)}
    </div>}
    {!client.lookOnly && notes !== null && <>
      <div className="flex flex-wrap gap-2">{STICKY_COLOURS.map((colour, index) => <button key={colour} type="button" title={t('Change selected notes colour')} aria-label={`${t('Change selected notes colour')} ${index + 1}`} style={{ backgroundColor: colour }} disabled={busy || !selected.size} onClick={() => void perform(() => recolourStickies(client, path, [...selected], colour))}>●</button>)}</div>
      <label>{t('Your name')}<input value={author} disabled={busy} onChange={event => setAuthor(event.target.value)} /></label>
      <label>{t('New note')}<textarea ref={input} value={text} disabled={busy} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (text.trim() && author.trim()) add(); } }} /></label>
      <button type="button" disabled={busy || !text.trim() || !author.trim()} onClick={add}>{t('Add note')}</button>
    </>}
  </div>;
}
