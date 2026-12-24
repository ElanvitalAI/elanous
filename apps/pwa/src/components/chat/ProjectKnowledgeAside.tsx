'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { loadKnowledgeAside, saveInstructions, type ProjectKnowledgeAsideView } from '@/lib/project-knowledge';
import { replaceInstructionLine } from '@/lib/project-living';
import { useWords } from '@/lib/screen-words';

export function ProjectKnowledgeAside({ projectId }: { projectId: string }) {
  const { client } = useDaemon();
  const t = useWords();
  const fetcher = useCallback((path: string, init?: RequestInit) => client.fetchResponse(path, init), [client]);
  const [view, setView] = useState<ProjectKnowledgeAsideView | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // DESKTOP-KNOWLEDGE-PANEL-COLLAPSE — folded by default: no aside in the row (zero width), only a floating toggle.
  const [open, setOpen] = useState(false);
  // A read applies only if nothing newer (another read or a finished save) happened since it started.
  const latest = useRef(0);
  // The project this panel shows now — a save that answers for another project never lands here.
  const current = useRef(projectId);
  current.current = projectId;
  useEffect(() => {
    if (!open) return;
    let active = true;
    const mine = ++latest.current;
    setView(null); setError(''); setEditing(null);
    void loadKnowledgeAside(fetcher, projectId).then((v) => { if (active && mine === latest.current) setView(v); })
      .catch((e: unknown) => { if (active && mine === latest.current) setError(e instanceof Error ? e.message : t('Could not load project knowledge.')); });
    return () => { active = false; };
  }, [fetcher, projectId, open]);
  const update = async (index: number, value: string) => {
    if (!view) return;
    setBusy(true); setError('');
    const forProject = projectId;
    try {
      const next = await saveInstructions(fetcher, forProject, replaceInstructionLine(view.instructions, index, value));
      if (forProject !== current.current) return;
      // The save's answer is the newest truth: any read still in flight (started before this landed) is dropped.
      latest.current += 1;
      setView({ ...next, contextFiles: view.contextFiles }); setEditing(null);
    } catch (e) { setError(e instanceof Error ? e.message : t('Could not save project knowledge.')); }
    finally { setBusy(false); }
  };
  if (!open) return <button type="button" data-el="knowledge-panel-toggle" aria-expanded={false} onClick={() => setOpen(true)}
    className="absolute right-3 top-2 z-10 hidden rounded border bg-background px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground lg:block">{t('What Elanous knows')}</button>;
  return <aside aria-label={t('What Elanous knows here')} data-el="knowledge-panel" className="hidden w-72 shrink-0 overflow-y-auto border-l p-4 lg:block">
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-semibold">{t('What Elanous knows here')}</h2>
      <button type="button" data-el="knowledge-panel-collapse" aria-expanded disabled={busy} onClick={() => setOpen(false)} aria-label={t('Hide what Elanous knows here')} className="text-xs text-muted-foreground underline">{t('Hide')}</button>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!view && !error && <p role="status">{t('Loading…')}</p>}
    {view && !view.instructions.trim() && view.entries.length === 0 && view.contextFiles.length === 0 && <p className="mt-3 text-sm text-muted-foreground">{t('Nothing added yet.')}</p>}
    {view?.instructions.split('\n').map((line, index) => line.trim() && <div key={index} className="mt-3 border-b pb-3 text-sm">
      {editing === index ? <><textarea aria-label={t('Edit knowledge')} value={draft} onChange={(e) => setDraft(e.target.value)} className="w-full rounded border bg-background p-2" />
        <button disabled={busy} onClick={() => void update(index, draft)}>{t('Save')}</button>{' '}
        <button disabled={busy} onClick={() => setEditing(null)}>{t('Cancel')}</button></> : <><p className="whitespace-pre-wrap">{line}</p>
        <button disabled={busy} onClick={() => { setEditing(index); setDraft(line); }} className="mr-3 underline">{t('Edit')}</button>
        <button disabled={busy} onClick={() => void update(index, '')} className="underline">{t('Forget')}</button></>}
    </div>)}
    {view && view.contextFiles.length > 0 && <ul aria-label={t('Project context files')} className="mt-3 space-y-1 text-sm">
      {view.contextFiles.map(({ file }) => <li key={file} className="break-words">{file}</li>)}
    </ul>}
    {view && view.entries.length > 0 && <p className="mt-4 text-sm"><a className="underline" href={`/app/project/?id=${encodeURIComponent(projectId)}`}>{t('Manage knowledge files ({count})', { count: view.entries.length })}</a></p>}
  </aside>;
}
