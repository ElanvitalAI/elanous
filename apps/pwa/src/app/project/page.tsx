'use client';

// DESKTOP-PROJECT-KNOWLEDGE (0.4.4 · 대표 12-03) — the Project panel: instructions + knowledge files that every chat in
// this project draws on (retrieved passages with citations). Route: /app/project?id=<projectId> (desktop: one project
// per folder). Logic lives in lib/project-knowledge.ts; this file renders.
import { useCallback, useEffect, useState, type DragEvent } from 'react';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import {
  addPath,
  formatSize,
  loadKnowledge,
  reindex,
  removeEntry,
  saveInstructions,
  searchKnowledge,
  statusLabel,
  totalsLine,
  uploadFile,
  type KnowledgeHitView,
  type ProjectKnowledgeView,
} from '@/lib/project-knowledge';

type ProjectSummary = { id: string; name: string };

export default function ProjectPage() {
  const { client } = useDaemon();
  const fetcher = useCallback((path: string, init?: RequestInit) => client.fetchResponse(path, init), [client]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectId, setProjectId] = useState('');
  const [view, setView] = useState<ProjectKnowledgeView | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [folderPath, setFolderPath] = useState('');
  const [question, setQuestion] = useState('');
  const [hits, setHits] = useState<KnowledgeHitView[] | null>(null);

  useEffect(() => {
    const params = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search);
    const fromUrl = params?.get('id') ?? params?.get('project') ?? '';
    void (async () => {
      try {
        const res = await fetcher('/v1/projects');
        const body = await res.json() as { projects?: ProjectSummary[] };
        const list = Array.isArray(body.projects) ? body.projects : [];
        setProjects(list);
        setProjectId(fromUrl || list[0]?.id || '');
      } catch {
        setMessage({ kind: 'error', text: 'Could not load projects. Check the connection to Elanous.' });
      }
    })();
  }, [fetcher]);

  const apply = useCallback((next: ProjectKnowledgeView) => { setView(next); }, []);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    setHits(null);
    void loadKnowledge(fetcher, projectId).then((next) => {
      if (!active) return;
      setView(next);
      setDraft(next.instructions);
    }).catch((error: unknown) => {
      if (active) setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Could not load the project.' });
    });
    return () => { active = false; };
  }, [fetcher, projectId]);

  const run = useCallback(async (task: () => Promise<ProjectKnowledgeView | void>, done?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await task();
      if (next) apply(next);
      if (done) setMessage({ kind: 'info', text: done });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Something went wrong.' });
    } finally {
      setBusy(false);
    }
  }, [apply]);

  const addFiles = useCallback((files: File[]) => {
    if (!view || files.length === 0) return;
    void run(async () => {
      let last: ProjectKnowledgeView | undefined;
      for (const file of files) last = await uploadFile(fetcher, projectId, file, view.limits.maxFileBytes, view.limits.maxFileLabel);
      return last;
    }, files.length === 1 ? `Added ${files[0]!.name}.` : `Added ${files.length} files.`);
  }, [fetcher, projectId, run, view]);

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    addFiles(Array.from(event.dataTransfer.files));
  };

  const dirty = view !== null && draft !== view.instructions;

  return <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-8" data-project-knowledge-panel="">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Project</h1>
      {projects.length > 0 && <select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}
        className="rounded-md border bg-background px-3 py-2">
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>}
    </header>

    {message && <p role={message.kind === 'error' ? 'alert' : 'status'}
      className={message.kind === 'error' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{message.text}</p>}
    {projects.length === 0 && !message && <p role="status">No projects yet. Open a folder in Elanous Desktop to create one.</p>}

    {view && <>
      <section className="flex flex-col gap-2" aria-labelledby="instructions-title">
        <h2 id="instructions-title" className="text-lg font-semibold">Instructions</h2>
        <p className="text-sm text-muted-foreground">Every chat in this project follows these instructions.</p>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={7} maxLength={view.limits.maxInstructionsChars}
          placeholder="For example: Answer in English. Our customers are small restaurants. Always cite the file you used."
          className="w-full rounded-md border bg-background p-3 font-mono text-sm" />
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>{draft.length} / {view.limits.maxInstructionsChars}</span>
          <button type="button" disabled={!dirty || busy} onClick={() => void run(() => saveInstructions(fetcher, projectId, draft), 'Instructions saved.')}
            className="rounded-md border px-3 py-2 disabled:opacity-50">Save instructions</button>
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="knowledge-title">
        <div className="flex items-center justify-between gap-3">
          <h2 id="knowledge-title" className="text-lg font-semibold">Knowledge</h2>
          <button type="button" disabled={busy} onClick={() => void run(() => reindex(fetcher, projectId), 'Re-indexed.')}
            className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">Re-index</button>
        </div>
        <p className="text-sm text-muted-foreground">
          Each message in this project gets the {view.limits.topK} most relevant passages from these files, with citations.
          Markdown, text, PDF, Word, Excel/CSV and code files up to {view.limits.maxFileLabel}.
        </p>
        <div data-knowledge-dropzone="" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}
          className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed p-6 text-center ${dragging ? 'border-primary bg-primary/10' : ''}`}>
          <p>Drop files here</p>
          <label className="cursor-pointer text-sm underline">
            or choose files
            <input type="file" multiple className="sr-only" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
          </label>
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (folderPath.trim()) void run(() => addPath(fetcher, projectId, folderPath.trim()), 'Folder added.').then(() => setFolderPath('')); }}>
          <input value={folderPath} onChange={(e) => setFolderPath(e.target.value)} aria-label="Folder or file path"
            placeholder="Add a folder or file inside this project (absolute path)" className="flex-1 rounded-md border bg-background px-3 py-2 text-sm" />
          <button type="submit" disabled={busy || !folderPath.trim()} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">Add</button>
        </form>
        <ul className="flex flex-col divide-y rounded-lg border">
          {view.entries.length === 0 && <li className="p-3 text-sm text-muted-foreground">No knowledge files yet.</li>}
          {view.entries.map((entry) => <li key={entry.id} data-knowledge-entry={entry.id} className="flex flex-col gap-1 p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="break-all font-medium">{entry.type === 'folder' ? `${entry.name}/` : entry.name}</span>
              <button type="button" disabled={busy} onClick={() => void run(() => removeEntry(fetcher, projectId, entry.id), `Removed ${entry.name}.`)}
                className="text-sm underline disabled:opacity-50">Remove</button>
            </div>
            <span className="text-sm text-muted-foreground" data-knowledge-status={entry.status}>
              {statusLabel(entry.status)}
              {entry.type === 'folder' ? ` · ${entry.files} ${entry.files === 1 ? 'file' : 'files'}` : ''}
              {` · ${entry.chunks} ${entry.chunks === 1 ? 'passage' : 'passages'} · ${formatSize(entry.bytes)}`}
            </span>
            {entry.error && <span className="text-sm text-destructive">{entry.error}</span>}
          </li>)}
        </ul>
        <p className="text-sm text-muted-foreground">{totalsLine(view)}</p>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="test-title">
        <h2 id="test-title" className="text-lg font-semibold">Test a question</h2>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (question.trim()) void searchKnowledge(fetcher, projectId, question.trim()).then(setHits).catch((error: unknown) => setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Search failed.' })); }}>
          <input value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Question"
            placeholder="See which passages a chat message would get" className="flex-1 rounded-md border bg-background px-3 py-2 text-sm" />
          <button type="submit" disabled={!question.trim()} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">Search</button>
        </form>
        {hits && hits.length === 0 && <p className="text-sm text-muted-foreground">No passage matched. Chats will answer without project knowledge.</p>}
        {hits && hits.length > 0 && <ol className="flex flex-col gap-2">
          {hits.map((hit) => <li key={`${hit.n}-${hit.citation}`} data-elanous-citation="" className="rounded-lg border p-3">
            <p className="text-sm font-medium">[{hit.n}] Source: {hit.citation}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{hit.text.length > 600 ? `${hit.text.slice(0, 600)}…` : hit.text}</p>
          </li>)}
        </ol>}
      </section>
    </>}

    <Link href={projectId ? `/chat?project=${encodeURIComponent(projectId)}` : '/chat'} className="text-sm underline">Back to chat</Link>
  </main>;
}
