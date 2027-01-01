'use client';

// DESIGN-DOCS-TABS — the first viewer: a document as plain text. Typing is kept as a draft until it is saved (lib/design/doc-drafts.ts).
import { useCallback, useEffect, useRef, useState } from 'react';
import { read, readerFailed, write } from '@/lib/design/design-docs-client';
import { dropDraft, keepDraft, readDraft } from '@/lib/design/doc-drafts';
import { useWords } from '@/lib/screen-words';
import { DOC_BAR_MAIN, DocBar, DocReadOnly } from '@/lib/design/doc-bar';
import { docEditable } from '../../../../../../src/design/docs/doc-kinds';
import type { DocViewProps } from './viewers';

const REFUSED = {
  gone: 'This file is not there any more.',
  'too-large': 'This file is too large to open here.',
  outside: 'This file is outside the project folder.',
  'not-a-document': 'This kind of file cannot be shown here.',
  changed: 'The file changed after you opened it, so it was not saved.',
  'not-editable': 'This file can only be read here.',
  'invalid-state-metadata': 'The lines at the top of this file cannot be read, so it was not saved. Your text is still here.',
} as const;

type Seen =
  | { readonly state: 'loading' }
  | { readonly state: 'ready' }
  | { readonly state: 'refused'; readonly reason: keyof typeof REFUSED | 'no-text' }
  | { readonly state: 'failed'; readonly raw: string };

/** `onText` = the text as it stands, for a viewer that shows something made of it beside it. */
export default function TextDoc({ client, path, onDirty, onText }: DocViewProps & { readonly onText?: (text: string) => void }) {
  const t = useWords();
  const editable = docEditable(path) && !client.lookOnly;
  const [seen, setSeen] = useState<Seen>({ state: 'loading' });
  const [text, setText] = useState('');
  const [note, setNote] = useState<keyof typeof REFUSED | 'old-draft' | 'not-kept' | 'unsaved' | null>(null);
  const [saving, setSaving] = useState(false);
  const [round, setRound] = useState(0);
  const disk = useRef({ text: '', version: '' });
  const typed = useRef('');

  useEffect(() => {
    let live = true;
    setSeen({ state: 'loading' }); setNote(null);
    void read(client, path).then((answer) => {
      if (!live) return;
      const draft = client.lookOnly ? null : readDraft(path); // one who only looks has nothing unsaved
      if (!answer.ok || answer.text === undefined) {
        // The file cannot be read, but words typed for it are still shown, so that they can be copied.
        if (draft) { disk.current = { text: '', version: draft.version }; typed.current = draft.text; setText(draft.text); onDirty(true); setNote(answer.ok ? null : answer.reason); setSeen({ state: 'ready' }); return; }
        setSeen({ state: 'refused', reason: answer.ok ? 'no-text' : answer.reason });
        return;
      }
      const mine = draft && draft.text !== answer.text ? draft : null;
      if (draft && !mine) dropDraft(path);
      disk.current = { text: answer.text, version: mine ? mine.version : answer.version };
      typed.current = mine ? mine.text : answer.text;
      setText(typed.current);
      onDirty(mine !== null);
      if (mine && mine.version !== answer.version) setNote('old-draft');
      setSeen({ state: 'ready' });
    }, (error: unknown) => {
      if (live) {
        const message = 'The file could not be read. Try again.';
        setSeen({ state: 'failed', raw: String(error) });
        void readerFailed(client, path, message).catch(() => {});
      }
    });
    return () => { live = false; };
  }, [client, path, round, onDirty]);

  const ready = seen.state === 'ready';
  useEffect(() => { if (ready) onText?.(text); }, [onText, ready, text]);

  const change = (next: string): void => {
    typed.current = next;
    setText(next);
    const dirty = next !== disk.current.text;
    onDirty(dirty);
    if (!dirty) dropDraft(path);
    else if (!keepDraft(path, { text: next, version: disk.current.version })) setNote('not-kept');
  };

  const save = useCallback(async (): Promise<void> => {
    if (!editable || saving || typed.current === disk.current.text) return;
    const sent = typed.current;
    setSaving(true); setNote(null);
    try {
      const answer = await write(client, path, sent, disk.current.version);
      if (!answer.ok) { setNote(answer.reason); return; }
      // The program may have written another state line than was sent (an approved document that is changed goes back to review).
      const written = answer.text ?? sent;
      disk.current = { text: written, version: answer.version };
      // Words typed while the file was being written are still not saved.
      const more = typed.current !== sent;
      if (!more && written !== sent) { typed.current = written; setText(written); }
      if (more) keepDraft(path, { text: typed.current, version: answer.version }); else dropDraft(path);
      onDirty(more);
    } catch {
      setNote('unsaved');
    } finally {
      setSaving(false);
    }
  }, [client, path, editable, saving, onDirty]);

  const reload = (): void => { dropDraft(path); onDirty(false); setRound((n) => n + 1); };

  if (seen.state === 'loading') return <p className="p-4 text-sm text-muted-foreground">{t('Opening the file…')}</p>;
  if (seen.state === 'refused') return <p className="p-4 text-sm text-muted-foreground">{t(seen.reason === 'no-text' ? 'This kind of file cannot be shown here yet.' : REFUSED[seen.reason])}</p>;
  if (seen.state === 'failed') return (
    <div className="space-y-2 p-4">
      <p className="text-sm">{t('The file could not be read. Try again.')}</p>
      <button type="button" onClick={() => setRound((n) => n + 1)}>{t('Read again')}</button>
      <details className="text-xs text-muted-foreground"><summary>{t('Details')}</summary>{seen.raw}</details>
    </div>
  );
  const dirty = text !== disk.current.text;
  const stale = note === 'changed' || note === 'old-draft';
  return (
    <div data-el="design.docs.text" className="flex h-full min-h-0 flex-col" onKeyDown={(event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); }
    }}>
      <DocBar>
        {!editable && <DocReadOnly />}
        {editable && (dirty || saving) && <>
          <span className="whitespace-nowrap text-xs text-muted-foreground max-sm:sr-only" aria-live="polite">{t(saving ? 'Saving…' : 'Not saved')}</span>
          <button type="button" data-el="design.docs.save" disabled={saving} onClick={() => void save()} className={DOC_BAR_MAIN}>{t('Save')}</button>
        </>}
      </DocBar>
      {note && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted px-3 py-2 text-sm">
        <p className="min-w-0 flex-1">{t(note === 'old-draft' ? 'The file changed after you typed this. Your text is shown.'
          : note === 'not-kept' ? 'This browser cannot keep your text. Save before you leave.'
          : note === 'unsaved' ? 'It could not be saved. Your text is still here. Try again.' : REFUSED[note])}</p>
        {stale && <button type="button" onClick={() => void navigator.clipboard?.writeText(typed.current)}>{t('Copy my text')}</button>}
        {stale && <button type="button" data-el="design.docs.reload" onClick={reload}>{t('Drop my text and open the new file')}</button>}
      </div>}
      <textarea data-el="design.docs.textarea" value={text} readOnly={!editable} spellCheck={false} aria-label={path}
        onChange={(event) => change(event.target.value)}
        className="min-h-0 w-full flex-1 resize-none rounded-none border-0 bg-background p-3 text-base leading-relaxed outline-none sm:text-sm" />
    </div>
  );
}
