'use client';

// DESKTOP-UTILITIES-MENU · Notes — the Markdown notes of the folder the person picked (Obsidian vault or any plain
// folder · no git): list (newest first) · search (names and text) · open · edit · new note. Daemon:
// /v1/desktop/notes (src/nexus/api/desktop-notes-route.ts).
// DESKTOP-NOTE-MARKDOWN-PREVIEW (대표 12-04 17:41) — an opened note shows rendered (the vault renderer · NoteView: headings,
// tables, mermaid, [[links]] that open the linked note, pictures from the folder); «Edit» shows the text to change.
import { useCallback, useEffect, useState } from 'react';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { NoteView } from '@/components/vault/NoteView';

type Note = { path: string; title: string; mtimeMs: number; snippet?: string };
type Open = { path: string; text: string; mtimeMs: number; dirty: boolean };

const q = (folder: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ folder, ...extra }).toString();

/** «Meeting notes» → «Meeting notes.md» · keeps sub-folders («Projects/Plan» → «Projects/Plan.md»). */
export function newNotePath(name: string): string | null {
  const clean = name.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/[<>:"|?*]/g, '');
  if (!clean || clean.split('/').some((part) => part === '..' || part === '')) return null;
  return /\.md$/i.test(clean) ? clean : `${clean}.md`;
}

export function NotesUtility({ folder, onChangeFolder }: { folder: string; onChangeFolder: () => void }) {
  const { client } = useDaemon();
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<Open | null>(null);
  const [message, setMessage] = useState('');
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState(false);
  useUnsavedEdit(open?.dirty === true);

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
      setMessage(why === 'folder-not-found' ? 'This folder is gone. Choose your vault folder again.' : `Could not read the folder (${why}).`);
    }
  }, [client, folder]);
  useEffect(() => {
    const timer = setTimeout(() => { void load(query); }, query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  const openNote = async (path: string) => {
    if (open?.dirty && !window.confirm('Discard your unsaved changes?')) return;
    try {
      const body = await client.fetchJson<{ path: string; text: string; mtimeMs: number }>(`/v1/desktop/notes/read?${q(folder, { path })}`);
      setOpen({ ...body, dirty: false });
      setEditing(false);
    } catch (error) {
      setMessage(`Could not open ${path} (${error instanceof Error ? error.message : String(error)}).`);
    }
  };
  const write = async (path: string, text: string, create: boolean, baseMtimeMs?: number) =>
    client.fetchJson<{ path: string; mtimeMs: number }>('/v1/desktop/notes/file', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ folder, path, text, create, ...(baseMtimeMs !== undefined ? { baseMtimeMs } : {}) }),
    });
  const save = async () => {
    if (!open) return;
    try {
      const saved = await write(open.path, open.text, false, open.mtimeMs);
      setOpen({ ...open, mtimeMs: saved.mtimeMs, dirty: false });
      setMessage('Saved.');
      void load(query);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      setMessage(why === 'note-changed' ? 'This note changed on disk since you opened it. Copy your text, reopen the note, then save again.' : `Not saved (${why}).`);
    }
  };
  const create = async () => {
    const path = newNotePath(newName);
    if (!path) { setMessage('Give the note a name.'); return; }
    try {
      const title = path.split('/').pop()!.replace(/\.md$/i, '');
      const saved = await write(path, `# ${title}\n\n`, true);
      setNewName('');
      setOpen({ path: saved.path, text: `# ${title}\n\n`, mtimeMs: saved.mtimeMs, dirty: false });
      setEditing(true);
      void load(query);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      setMessage(why === 'note-exists' ? `«${path}» already exists — opened it instead.` : `Not created (${why}).`);
      if (why === 'note-exists') void openNote(path);
    }
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(220px,320px)_1fr] gap-4" data-elanous-notes>
      <aside className="flex min-h-0 flex-col gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate" title={folder} data-elanous-notes-folder>{folder}</span>
          <button type="button" onClick={onChangeFolder} className="shrink-0 underline">Change</button>
        </div>
        <input type="search" aria-label="Search notes" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search notes"
          className="rounded border border-border bg-background px-2 py-1.5 text-sm" />
        <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <input aria-label="New note name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New note name"
            className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-sm" />
          <button type="submit" className="rounded border border-border px-2 text-sm">New</button>
        </form>
        <p className="text-xs text-muted-foreground" data-elanous-notes-count={notes?.length ?? 0}>
          {notes === null ? 'Loading…' : query ? `${notes.length} found` : `${total} notes`}
        </p>
        <ul className="min-h-0 flex-1 overflow-y-auto rounded border border-border">
          {notes?.map((note) => (
            <li key={note.path}>
              <button type="button" onClick={() => void openNote(note.path)} data-elanous-note={note.path}
                className={`block w-full px-2 py-1.5 text-left text-sm hover:bg-muted ${open?.path === note.path ? 'bg-muted' : ''}`}>
                <span className="block truncate font-medium">{note.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{note.snippet || note.path}</span>
              </button>
            </li>
          ))}
          {notes?.length === 0 && !message && <li className="p-2 text-sm text-muted-foreground">{query ? 'No notes match.' : 'No notes yet. Name one above to start.'}</li>}
        </ul>
      </aside>
      <section className="flex min-h-0 flex-col gap-2" aria-label="Note">
        {message && <p className="text-sm text-muted-foreground" role="status">{message}</p>}
        {open ? (
          <>
            <div className="flex items-center gap-2">
              <h2 className="min-w-0 flex-1 truncate text-sm font-medium" data-elanous-note-open={open.path}>{open.path}</h2>
              <button type="button" onClick={() => setEditing(!editing)} aria-pressed={editing} data-elanous-note-mode={editing ? 'edit' : 'view'}
                className="rounded border border-border px-3 py-1 text-sm">{editing ? 'Preview' : 'Edit'}</button>
              <button type="button" onClick={() => void save()} disabled={!open.dirty}
                className="rounded bg-primary px-3 py-1 text-sm text-primary-foreground disabled:opacity-50">Save</button>
            </div>
            {editing ? (
              <textarea aria-label="Note text" value={open.text} onChange={(e) => setOpen({ ...open, text: e.target.value, dirty: true })}
                onKeyDown={(e) => { if (e.key === 's' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }}
                className="min-h-[50vh] flex-1 rounded border border-border bg-background p-3 font-mono text-sm" />
            ) : (
              <div className="min-h-[50vh] flex-1 overflow-y-auto rounded border border-border bg-background">
                <NoteView folder={folder} path={open.path} text={open.text} onOpenNote={(path) => void openNote(path)} />
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Open a note on the left, or make a new one.</p>
        )}
      </section>
    </div>
  );
}
