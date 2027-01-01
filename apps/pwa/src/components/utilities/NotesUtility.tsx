'use client';

// DESKTOP-UTILITIES-MENU · Notes — the Markdown notes of the folder the person picked (Obsidian vault or any plain
// folder · no git): list (newest first) · search (names and text) · open · edit · new note. Daemon:
// /v1/desktop/notes (src/nexus/api/desktop-notes-route.ts).
// An opened note is the finished page, edited where it stands (FolderNote · components/markdown).
import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { FolderNote } from '@/components/utilities/FolderNote';
import { PlainError } from '@/components/shell/PlainError';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useWords } from '@/lib/screen-words';

type Note = { path: string; title: string; mtimeMs: number; snippet?: string };

const q = (folder: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ folder, ...extra }).toString();

/** «Meeting notes» → «Meeting notes.md» · keeps sub-folders («Projects/Plan» → «Projects/Plan.md»). */
export function newNotePath(name: string): string | null {
  const clean = name.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/[<>:"|?*]/g, '');
  if (!clean || clean.split('/').some((part) => part === '..' || part === '')) return null;
  return /\.md$/i.test(clean) ? clean : `${clean}.md`;
}

export function NotesUtility({ folder, onChangeFolder }: { folder: string; onChangeFolder: () => void }) {
  const t = useWords();
  const { client } = useDaemon();
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [message, setNotice] = useState('');
  const [raw, setRaw] = useState<string | null>(null);
  const setMessage = useCallback((said: string, program: string | null = null) => { setNotice(said); setRaw(program); }, []);
  const [newName, setNewName] = useState('');

  const load = useCallback(async (search: string) => {
    try {
      const body = await client.fetchJson<{ notes?: Note[]; matches?: Note[]; total: number }>(
        `/v1/desktop/notes?${q(folder, search.trim() ? { q: search } : {})}`);
      setNotes(body.matches ?? body.notes ?? []);
      setTotal(body.total);
      setMessage('');
    } catch (error) {
      setNotes([]);
      const why = error instanceof Error ? error.message : String(error);
      if (why === 'folder-not-found') setMessage(t('This folder is gone. Choose your vault folder again.'));
      else setMessage(t('Could not read the folder. Choose it again, or check that Elanous is running.'), why);
    }
  }, [client, folder, setMessage, t]);
  useEffect(() => {
    const timer = setTimeout(() => { void load(query); }, query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  const openNote = (path: string) => {
    if (path === open || (dirty && !window.confirm(t('Discard your unsaved changes?')))) return;
    setMessage(''); setDirty(false); setOpen(path);
  };
  const write = async (path: string, text: string, create: boolean) =>
    client.fetchJson<{ path: string; mtimeMs: number }>('/v1/desktop/notes/file', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ folder, path, text, create }),
    });
  const create = async () => {
    const path = newNotePath(newName);
    if (!path) { setMessage(t('Give the note a name.')); return; }
    if (dirty && !window.confirm(t('Discard your unsaved changes?'))) return;
    try {
      const title = path.split('/').pop()!.replace(/\.md$/i, '');
      const saved = await write(path, `# ${title}\n\n`, true);
      setNewName('');
      setDirty(false); setOpen(saved.path);
      void load(query);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (why === 'note-exists') setMessage(t('«{name}» is already there, so it was opened.', { name: path }));
      else setMessage(t('The note was not made. Try again in a moment.'), why);
      if (why === 'note-exists') { setDirty(false); setOpen(path); }
    }
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(14rem,20rem)_1fr] gap-4" data-elanous-notes>
      <aside className="flex min-h-0 flex-col gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate" title={folder} data-elanous-notes-folder>{folder}</span>
          <button type="button" onClick={onChangeFolder} className="shrink-0 underline">{t('Change')}</button>
        </div>
        <Input type="search" aria-label={t('Search notes')} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search notes')} />
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <Input aria-label={t('New note name')} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('New note name')} className="flex-1" />
          <Button type="submit" variant="outline">{t('New')}</Button>
        </form>
        <p className="text-xs text-muted-foreground" data-elanous-notes-count={notes?.length ?? 0}>
          {notes === null ? t('Loading…') : query ? t('{count} found', { count: notes.length }) : t('{count} notes', { count: total })}
        </p>
        <ul className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card">
          {notes?.map((note) => (
            <li key={note.path}>
              <button type="button" onClick={() => openNote(note.path)} data-elanous-note={note.path}
                className={`block w-full px-2 py-1.5 text-left text-sm hover:bg-muted ${open === note.path ? 'bg-muted' : ''}`}>
                <span className="block truncate font-medium">{note.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{note.snippet || note.path}</span>
              </button>
            </li>
          ))}
          {notes?.length === 0 && !message && <li className="p-2 text-sm text-muted-foreground">{query ? t('No notes match.') : t('No notes yet. Name one above to start.')}</li>}
        </ul>
      </aside>
      <section className="flex min-h-0 flex-col gap-2" aria-label={t('Note')}>
        {message && (raw ? <PlainError raw={raw}>{message}</PlainError> : <p className="text-sm text-muted-foreground" role="status">{message}</p>)}
        {open ? (
          <FolderNote key={`${folder}/${open}`} folder={folder} path={open} onOpen={openNote} onSaved={() => { setDirty(false); void load(query); }} onDirty={setDirty} />
        ) : (
          <p className="text-sm text-muted-foreground">{t('Open a note on the left, or make a new one.')}</p>
        )}
      </section>
    </div>
  );
}
