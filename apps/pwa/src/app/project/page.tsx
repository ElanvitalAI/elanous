'use client';

// DESKTOP-PROJECT-KNOWLEDGE (0.4.4 · 대표 12-03) — the Project panel: instructions + knowledge files that every chat in
// this project draws on (retrieved passages with citations). Route: /app/project?id=<projectId> (desktop: one project
// per folder). Logic lives in lib/project-knowledge.ts; this file renders.
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { NewProjectButton } from '@/components/chat/NewProjectButton';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { useWords, type Words } from '@/lib/screen-words';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import {
  addPath,
  countLine,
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
import {
  addContextFile,
  addContextFiles,
  addFilesLine,
  CONTEXT_KIND_LABEL,
  ORGAN_STATE_LABEL,
  readList,
  loadProjectContext,
  projectConversations,
  projectOrgans,
  projectOutputs,
  readRows,
  type ProjectContextView,
} from '@/lib/project-screen';
import type { SessionStoreCard } from '@/lib/sessions-store-api';
import type { ArtifactView, OrganSummary } from '@/lib/work-canvas';

type ProjectSummary = { id: string; name: string };

export default function ProjectPage() {
  const { client } = useDaemon();
  const t = useWords();
  // The loaders speak through this one: the language settling after the first paint must not load everything again.
  const words = useRef(t);
  words.current = t;
  const say = useCallback<Words>((text, values) => words.current(text, values), []);
  const [desktop, setDesktop] = useState(false);
  useEffect(() => { setDesktop(isDesktopUserAgent(navigator.userAgent)); }, []);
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
  // DESKTOP-PROJECT-CONTEXT (§5h ③) — conversations · context files · «Read:» evidence · outputs · organs of this project.
  const [context, setContext] = useState<ProjectContextView | null>(null);
  const [sessions, setSessions] = useState<SessionStoreCard[]>([]);
  const [organs, setOrgans] = useState<OrganSummary[] | null>(null);
  const [screenErrors, setScreenErrors] = useState<Array<{ part: 'context' | 'conversations' | 'organs' | 'outputs'; text: string }>>([]);
  // null = loading · the project id whose parts are shown; a late answer for another project (or an older load) is dropped
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const loadSeq = useRef(0);
  // the project on screen now — an upload that finishes after a switch must not reload (or speak) for the old project
  const shownProject = useRef('');
  shownProject.current = projectId;
  const [outputs, setOutputs] = useState<ArtifactView[]>([]);
  const [ctxDragging, setCtxDragging] = useState(false);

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
        setMessage({ kind: 'error', text: say('Could not load projects. Check the connection to Elanous.') });
      }
    })();
  }, [fetcher, say]);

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
      if (active) setMessage({ kind: 'error', text: error instanceof Error ? error.message : say('Could not load the project.') });
    });
    return () => { active = false; };
  }, [fetcher, projectId, say]);

  const loadScreen = useCallback(async (id: string) => {
    const mine = ++loadSeq.current;
    const current = (): boolean => mine === loadSeq.current;
    const errors: Array<{ part: 'context' | 'conversations' | 'organs' | 'outputs'; text: string }> = [];
    // null = this daemon has no context API (404); any other failure is said, not shown as an empty project
    const ctx = await loadProjectContext(fetcher, id).catch((error: unknown) => {
      errors.push({ part: 'context', text: error instanceof Error ? error.message : say('Could not read the project context.') });
      return null;
    });
    const [store, organList] = await Promise.all([
      readList<{ sessions?: SessionStoreCard[] }>(fetcher, '/v1/sessions/store', 'the conversations', say),
      readList<{ organs?: OrganSummary[] }>(fetcher, '/v1/organs', 'the Elan organs', say),
    ]);
    if (!current()) return;
    setContext(ctx);
    if (store.ok) setSessions(projectConversations(Array.isArray(store.value.sessions) ? store.value.sessions : [], id)); else errors.push({ part: 'conversations', text: store.error });
    const allOrgans = organList.ok ? (Array.isArray(organList.value.organs) ? organList.value.organs : []) : null;
    if (!organList.ok) errors.push({ part: 'organs', text: organList.error });
    setOrgans(allOrgans);
    const theirs = projectOrgans(ctx?.reads ?? [], allOrgans);
    const lists = await Promise.all(theirs.map((o) => readList<{ artifacts?: ArtifactView[] }>(fetcher, `/v1/artifacts?organ=${encodeURIComponent(o.organ)}`, say('the outputs of {name}', { name: o.title }), say)));
    if (!current()) return;
    for (const l of lists) if (!l.ok) errors.push({ part: 'outputs', text: l.error });
    setOutputs(projectOutputs(lists.map((l) => (l.ok && Array.isArray(l.value.artifacts) ? l.value.artifacts : []))));
    setScreenErrors(errors);
    setLoadedFor(id);
  }, [fetcher, say]);

  useEffect(() => {
    if (!projectId) return;
    setLoadedFor(null);
    setContext(null); setSessions([]); setOrgans(null); setOutputs([]); setScreenErrors([]);
    void loadScreen(projectId);
  }, [loadScreen, projectId]);

  const run = useCallback(async (task: () => Promise<ProjectKnowledgeView | void>, done?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await task();
      if (next) apply(next);
      if (done) setMessage({ kind: 'info', text: done });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : say('Something went wrong.') });
    } finally {
      setBusy(false);
    }
  }, [apply, say]);

  const addFiles = useCallback((files: File[]) => {
    if (!view || files.length === 0) return;
    void run(async () => {
      let last: ProjectKnowledgeView | undefined;
      for (const file of files) last = await uploadFile(fetcher, projectId, file, view.limits.maxFileBytes, view.limits.maxFileLabel);
      return last;
    }, files.length === 1 ? say('Added {name}.', { name: files[0]!.name }) : say('Added {count} files.', { count: files.length }));
  }, [fetcher, projectId, run, say, view]);

  const addContextFilesNow = useCallback((files: File[]) => {
    if (!view || files.length === 0) return;
    setBusy(true);
    setMessage(null);
    void (async () => {
      const target = projectId;
      const result = await addContextFiles(files, (file) => addContextFile(fetcher, target, file, view.limits.maxFileBytes, view.limits.maxFileLabel));
      setBusy(false);
      if (shownProject.current !== target) return; // switched away meanwhile: the other project's screen stays as it is
      // re-read the server either way: files added before a refusal are there
      await loadScreen(target);
      if (shownProject.current === target) setMessage(addFilesLine(result, say));
    })();
  }, [fetcher, loadScreen, projectId, say, view]);

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    addFiles(Array.from(event.dataTransfer.files));
  };

  const dirty = view !== null && draft !== view.instructions;
  useUnsavedEdit(dirty);

  return <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-8" data-project-knowledge-panel="">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">{t('Project')}</h1>
      {projects.length > 0 && <select aria-label={t('Project')} value={projectId} onChange={(e) => setProjectId(e.target.value)}
        className="rounded-md border bg-background px-3 py-2">
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>}
    </header>

    {message && <p role={message.kind === 'error' ? 'alert' : 'status'}
      className={message.kind === 'error' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{message.text}</p>}
    {projects.length === 0 && !message && <div className="flex flex-col items-start gap-3">
      <p role="status">{t('No projects yet.')}</p>
      <NewProjectButton desktop={desktop} variant="inline" />
    </div>}

    {view && <>
      {screenErrors.length > 0 && <div role="alert" className="flex flex-col gap-1 text-sm text-destructive" data-project-screen-errors="">
        {screenErrors.map((e) => <p key={`${e.part}:${e.text}`}>{e.text}</p>)}
      </div>}

      <section className="flex flex-col gap-2" aria-labelledby="chats-title" data-project-conversations="">
        <div className="flex items-center justify-between gap-3">
          <h2 id="chats-title" className="text-lg font-semibold">{t('Conversations')}</h2>
          <Link href={`/chat?project=${encodeURIComponent(projectId)}`} className="text-sm underline">{t('New chat')}</Link>
        </div>
        <ul className="flex flex-col divide-y rounded-lg border">
          {loadedFor !== projectId && <li className="p-3 text-sm text-muted-foreground">{t('Loading…')}</li>}
          {loadedFor === projectId && sessions.length === 0 && !screenErrors.some((e) => e.part === 'conversations') && <li className="p-3 text-sm text-muted-foreground">{t('No conversations in this project yet.')}</li>}
          {sessions.map((s) => <li key={s.id} className="flex items-center justify-between gap-3 p-3">
            <Link href={`/chat?project=${encodeURIComponent(projectId)}&session=${encodeURIComponent(s.id)}`} className="truncate font-medium underline-offset-2 hover:underline">{s.title || t('Untitled chat')}</Link>
            <span className="shrink-0 text-sm text-muted-foreground">{new Date(s.updatedAt).toLocaleString()}</span>
          </li>)}
        </ul>
      </section>

      {context && <section className="flex flex-col gap-3" aria-labelledby="context-title" data-project-context="">
        <h2 id="context-title" className="text-lg font-semibold">{t('Context')}</h2>
        <p className="text-sm text-muted-foreground">
          {t('Every chat in this project, and every Elan working in its folder, reads these files on its own: the instruction files whole, and the passages of «{folder}/» that match each message.', { folder: context.contextFolder })}
        </p>
        <div data-context-dropzone="" onDragOver={(e) => { e.preventDefault(); setCtxDragging(true); }} onDragLeave={() => setCtxDragging(false)}
          onDrop={(e) => { e.preventDefault(); setCtxDragging(false); addContextFilesNow(Array.from(e.dataTransfer.files)); }}
          className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed p-6 text-center ${ctxDragging ? 'border-primary bg-primary/10' : ''}`}>
          <p>{t('Drop files into {folder}/', { folder: context.contextFolder })}</p>
          <label className="cursor-pointer text-sm underline">
            {t('or choose files from a folder')}
            <input type="file" multiple className="sr-only" onChange={(e) => { addContextFilesNow(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
          </label>
        </div>
        <ul className="flex flex-col divide-y rounded-lg border">
          {context.files.length === 0 && <li className="p-3 text-sm text-muted-foreground">{t('No context files yet. Add {files} to the folder, or drop files above.', { files: context.instructionFiles.join(', ') })}</li>}
          {context.files.map((f) => <li key={`${f.kind}:${f.file}`} data-context-file={f.file} className="flex items-center justify-between gap-3 p-3">
            <span className="break-all font-medium">{f.file}</span>
            <span className="shrink-0 text-sm text-muted-foreground">{t(CONTEXT_KIND_LABEL[f.kind])} · {formatSize(f.bytes)}</span>
          </li>)}
        </ul>
      </section>}

      {context && <section className="flex flex-col gap-2" aria-labelledby="reads-title" data-project-reads="">
        <h2 id="reads-title" className="text-lg font-semibold">{t('Read recently')}</h2>
        {context.reads.length === 0 && <p className="text-sm text-muted-foreground">{t("Nothing has read this project's context yet.")}</p>}
        <ul className="flex flex-col gap-2">
          {readRows(context.reads, (id) => sessions.find((s) => s.id === id)?.title ?? null, (id) => organs?.find((o) => o.organ === id)?.title ?? null, t).map((row) =>
            <li key={row.key} className="rounded-lg border p-3 text-sm">
              <p className="font-medium">{row.who} <span className="font-normal text-muted-foreground">· {new Date(row.at).toLocaleString()}</span></p>
              {row.evidence.map((line) => <p key={line} className="font-mono text-xs text-muted-foreground" data-context-evidence="">{line}</p>)}
            </li>)}
        </ul>
      </section>}

      {context && <section className="flex flex-col gap-2" aria-labelledby="organs-title" data-project-organs="">
        <h2 id="organs-title" className="text-lg font-semibold">{t('Elan organs')}</h2>
        {projectOrgans(context.reads, organs).length === 0 && <p className="text-sm text-muted-foreground">{t('No Elan organ has worked in this project yet.')}</p>}
        <ul className="flex flex-col divide-y rounded-lg border empty:hidden">
          {projectOrgans(context.reads, organs).map((o) => <li key={o.organ} className="flex items-center justify-between gap-3 p-3">
            <Link href={`/work?organ=${encodeURIComponent(o.organ)}`} className="truncate font-medium underline-offset-2 hover:underline">{o.title}</Link>
            <span className="shrink-0 text-sm text-muted-foreground" data-organ-state={o.state}>{t(ORGAN_STATE_LABEL[o.state])}</span>
          </li>)}
        </ul>
      </section>}

      {context && <section className="flex flex-col gap-2" aria-labelledby="outputs-title" data-project-outputs="">
        <h2 id="outputs-title" className="text-lg font-semibold">{t('Outputs')}</h2>
        {outputs.length === 0 && !screenErrors.some((e) => e.part === 'outputs') && <p className="text-sm text-muted-foreground">{t('No outputs yet. What the organs make here appears in this list.')}</p>}
        <ul className="flex flex-col divide-y rounded-lg border empty:hidden">
          {outputs.map((a) => <li key={a.id} className="flex items-center justify-between gap-3 p-3">
            <span className="truncate font-medium">{a.title}</span>
            <span className="shrink-0 text-sm text-muted-foreground">{a.kind}{a.version > 1 ? ` · v${a.version}` : ''}</span>
          </li>)}
        </ul>
      </section>}

      <section className="flex flex-col gap-2" aria-labelledby="instructions-title">
        <h2 id="instructions-title" className="text-lg font-semibold">{t('Instructions')}</h2>
        <p className="text-sm text-muted-foreground">{t('Every chat in this project follows these instructions.')}</p>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={7} maxLength={view.limits.maxInstructionsChars}
          placeholder={t('For example: Answer in English. Our customers are small restaurants. Always cite the file you used.')}
          className="w-full rounded-md border bg-background p-3 font-mono text-sm" />
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>{draft.length} / {view.limits.maxInstructionsChars}</span>
          <button type="button" disabled={!dirty || busy} onClick={() => void run(() => saveInstructions(fetcher, projectId, draft), t('Instructions saved.'))}
            className="rounded-md border px-3 py-2 disabled:opacity-50">{t('Save instructions')}</button>
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="knowledge-title">
        <div className="flex items-center justify-between gap-3">
          <h2 id="knowledge-title" className="text-lg font-semibold">{t('Knowledge')}</h2>
          <button type="button" disabled={busy} onClick={() => void run(() => reindex(fetcher, projectId), t('Re-indexed.'))}
            className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">{t('Re-index')}</button>
        </div>
        <p className="text-sm text-muted-foreground">
          {t('Each message in this project gets the {count} most relevant passages from these files, with citations. Markdown, text, PDF, Word, Excel/CSV and code files up to {size}.', { count: view.limits.topK, size: view.limits.maxFileLabel })}
        </p>
        <div data-knowledge-dropzone="" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}
          className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed p-6 text-center ${dragging ? 'border-primary bg-primary/10' : ''}`}>
          <p>{t('Drop files here')}</p>
          <label className="cursor-pointer text-sm underline">
            {t('or choose files')}
            <input type="file" multiple className="sr-only" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
          </label>
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (folderPath.trim()) void run(() => addPath(fetcher, projectId, folderPath.trim()), t('Folder added.')).then(() => setFolderPath('')); }}>
          <input value={folderPath} onChange={(e) => setFolderPath(e.target.value)} aria-label={t('Folder or file path')}
            placeholder={t('Add a folder or file inside this project (absolute path)')} className="flex-1 rounded-md border bg-background px-3 py-2 text-sm" />
          <button type="submit" disabled={busy || !folderPath.trim()} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">{t('Add')}</button>
        </form>
        <ul className="flex flex-col divide-y rounded-lg border">
          {view.entries.length === 0 && <li className="p-3 text-sm text-muted-foreground">{t('No knowledge files yet.')}</li>}
          {view.entries.map((entry) => <li key={entry.id} data-knowledge-entry={entry.id} className="flex flex-col gap-1 p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="break-all font-medium">{entry.type === 'folder' ? `${entry.name}/` : entry.name}</span>
              <button type="button" disabled={busy} onClick={() => void run(() => removeEntry(fetcher, projectId, entry.id), t('Removed {name}.', { name: entry.name }))}
                className="text-sm underline disabled:opacity-50">{t('Remove')}</button>
            </div>
            <span className="text-sm text-muted-foreground" data-knowledge-status={entry.status}>
              {t(statusLabel(entry.status))}
              {entry.type === 'folder' ? ` · ${countLine(entry.files, 'file', t)}` : ''}
              {` · ${countLine(entry.chunks, 'passage', t)} · ${formatSize(entry.bytes)}`}
            </span>
            {entry.error && <span className="text-sm text-destructive">{entry.error}</span>}
          </li>)}
        </ul>
        <p className="text-sm text-muted-foreground">{totalsLine(view, t)}</p>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="test-title">
        <h2 id="test-title" className="text-lg font-semibold">{t('Test a question')}</h2>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (question.trim()) void searchKnowledge(fetcher, projectId, question.trim()).then(setHits).catch((error: unknown) => setMessage({ kind: 'error', text: error instanceof Error ? error.message : t('Search failed.') })); }}>
          <input value={question} onChange={(e) => setQuestion(e.target.value)} aria-label={t('Question')}
            placeholder={t('See which passages a chat message would get')} className="flex-1 rounded-md border bg-background px-3 py-2 text-sm" />
          <button type="submit" disabled={!question.trim()} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">{t('Search')}</button>
        </form>
        {hits && hits.length === 0 && <p className="text-sm text-muted-foreground">{t('No passage matched. Chats will answer without project knowledge.')}</p>}
        {hits && hits.length > 0 && <ol className="flex flex-col gap-2">
          {hits.map((hit) => <li key={`${hit.n}-${hit.citation}`} data-elanous-citation="" className="rounded-lg border p-3">
            <p className="text-sm font-medium">[{hit.n}] {t('Source: {name}', { name: hit.citation })}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{hit.text.length > 600 ? `${hit.text.slice(0, 600)}…` : hit.text}</p>
          </li>)}
        </ol>}
      </section>
    </>}

    <Link href={projectId ? `/chat?project=${encodeURIComponent(projectId)}` : '/chat'} className="text-sm underline">{t('Back to chat')}</Link>
  </main>;
}
