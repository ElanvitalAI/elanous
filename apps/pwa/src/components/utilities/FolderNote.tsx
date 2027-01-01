'use client';

// One note of a picked folder in the shared Markdown editor (components/markdown): the finished page, edited where it stands.
import { lazy, Suspense, useCallback, useMemo, useRef, useState } from 'react';
import type { MarkdownEditorHandle } from '@/components/markdown/MarkdownEditor';
import type { MarkdownPorts } from '@/components/markdown/MarkdownView';
import { useMarkdownFile, type MarkdownFilePort } from '@/components/markdown/use-markdown-file';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PlainError } from '@/components/shell/PlainError';
import { Button } from '@/components/ui/button';
import { linkedPath } from '@/components/markdown/markdown-rules';
import { noteImageSrc, noteReadUrl, noteResolveUrl } from '@/lib/note-view';
import { useAskAi } from '@/lib/use-ask-ai';
import { useWords } from '@/lib/screen-words';
import { useUnsavedEdit } from '@/lib/unsaved-edit';

const MarkdownEditor = lazy(() => import('@/components/markdown/MarkdownEditor'));
type Fetch = Pick<ReturnType<typeof useDaemon>['client'], 'fetchJson'>;
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function folderNoteFile(client: Fetch, folder: string, path: string): MarkdownFilePort {
  return {
    read: async () => { const note = await client.fetchJson<{ text: string; mtimeMs: number }>(noteReadUrl(folder, path)); return { ok: true, text: note.text, version: note.mtimeMs }; },
    write: async (text, version) => {
      try {
        const saved = await client.fetchJson<{ mtimeMs: number }>('/v1/desktop/notes/file', {
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, path, text, create: false, ...(version === undefined ? {} : { baseMtimeMs: Number(version) }) }),
        });
        return { ok: true, version: saved.mtimeMs };
      } catch (error) { return { ok: false, reason: reasonOf(error) === 'note-changed' ? 'changed' : reasonOf(error) }; }
    },
  };
}

export function FolderNote({ folder, path, onOpen, onSaved, onDirty }: { folder: string; path: string; onOpen: (path: string) => void; onSaved: () => void; onDirty: (dirty: boolean) => void }) {
  const t = useWords();
  const { client } = useDaemon();
  const port = useMemo(() => folderNoteFile(client, folder, path), [client, folder, path]);
  const { opened, save, problem, dirty, store, touched, now, again, takeOther } = useMarkdownFile(port, { onDirty });
  const [plain, setPlain] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const ask = useAskAi();
  const editor = useRef<MarkdownEditorHandle | null>(null), go = useRef(onOpen);
  go.current = onOpen;
  useUnsavedEdit(dirty);
  const hold = useCallback((handle: MarkdownEditorHandle | null) => { editor.current = handle; now.current = handle ? handle.file : null; }, [now]);
  const ports = useMemo((): MarkdownPorts => {
    const find = (target: string) => {
      const [name = '', ref] = target.split('#');
      setMissing(null);
      if (!name) { if (ref && !editor.current?.goTo(ref)) setMissing(target); return; }
      void client.fetchJson<{ path: string }>(noteResolveUrl(folder, path, target)).then((found) => go.current(found.path)).catch(() => setMissing(target));
    };
    return {
      imageSrc: (src) => noteImageSrc(folder, path, src),
      onWikilink: find,
      onLink: (href) => { const place = linkedPath(path, href); if (!place) setMissing(href); else if (place.path === path) find(`#${place.ref ?? ''}`); else go.current(place.path); },
      findNotes: async (query) => {
        const body = await client.fetchJson<{ notes?: { path: string }[]; matches?: { path: string }[] }>(`/v1/desktop/notes?${new URLSearchParams({ folder, ...(query.trim() ? { q: query } : {}) }).toString()}`);
        return (body.matches ?? body.notes ?? []).slice(0, 8).map((one) => ({ name: one.path.split('/').pop()!.replace(/\.md$/iu, ''), relPath: one.path }));
      },
    };
  }, [client, folder, path]);
  const keep = async (force = false) => { if (await store(force)) onSaved(); };

  if (opened.state === 'loading') return <p className="text-sm text-muted-foreground">{t('Loading…')}</p>;
  if (opened.state !== 'ready') return <div className="space-y-2"><PlainError raw={opened.state === 'failed' ? opened.raw : opened.reason}>{t('Could not open {name}.', { name: path })}</PlainError><Button type="button" variant="outline" onClick={again}>{t('Try again')}</Button></div>;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (dirty) void keep(); } }}>
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium" data-elanous-note-open={path}>{path}</h2>
        {dirty && <span className="text-xs text-muted-foreground" aria-live="polite">{t(save === 'saving' ? 'Saving…' : save === 'conflict' ? 'Changed in two places' : 'Not saved yet')}</span>}
        <Button type="button" variant="outline" onClick={() => setPlain((was) => !was)} aria-pressed={plain} data-elanous-note-mode={plain ? 'edit' : 'view'}>{t('Plain text')}</Button>
        <Button type="button" onClick={() => void keep()} disabled={!dirty || save === 'saving'}>{t('Save')}</Button>
      </div>
      {save === 'conflict' && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        <p className="min-w-0 flex-1 basis-60">{t('This note was changed outside this window. Keep mine replaces what was written there.')}</p>
        <Button type="button" variant="outline" onClick={() => void keep(true)}>{t('Keep mine')}</Button>
        <Button type="button" variant="outline" onClick={takeOther}>{t('Take the other one')}</Button>
      </div>}
      {problem && <PlainError raw={problem}>{t('Not saved. Your text is still here; try again in a moment.')}</PlainError>}
      {missing && <p role="status" className="text-sm text-muted-foreground">{t('No note is named «{name}».', { name: missing })}</p>}
      <div className="min-h-80 flex-1 overflow-hidden rounded-lg border border-border bg-card">
        <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">{t('Loading…')}</p>}>
          <MarkdownEditor key={opened.round} ref={hold} raw={opened.text} label={path} plain={plain} ports={ports} ask={ask} onChange={touched} />
        </Suspense>
      </div>
    </div>
  );
}
