'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { loadKnowledge, saveInstructions, type ProjectKnowledgeView } from '@/lib/project-knowledge';
import { replaceInstructionLine } from '@/lib/project-living';

export function ProjectKnowledgeAside({ projectId }: { projectId: string }) {
  const { client } = useDaemon();
  const fetcher = useCallback((path: string, init?: RequestInit) => client.fetchResponse(path, init), [client]);
  const [view, setView] = useState<ProjectKnowledgeView | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setView(null); setError(''); setEditing(null);
    void loadKnowledge(fetcher, projectId).then((v) => { if (active) setView(v); })
      .catch((e: unknown) => { if (active) setError(e instanceof Error ? e.message : 'Could not load project knowledge.'); });
    return () => { active = false; };
  }, [fetcher, projectId]);
  const update = async (index: number, value: string) => {
    if (!view) return;
    setBusy(true); setError('');
    try {
      const next = await saveInstructions(fetcher, projectId, replaceInstructionLine(view.instructions, index, value));
      setView(next); setEditing(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save project knowledge.'); }
    finally { setBusy(false); }
  };
  return <aside aria-label="What Elanous knows here" className="hidden w-72 shrink-0 overflow-y-auto border-l p-4 lg:block">
    <h2 className="font-semibold">What Elanous knows here</h2>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!view && !error && <p role="status">Loading…</p>}
    {view && !view.instructions.trim() && view.entries.length === 0 && <p className="mt-3 text-sm text-muted-foreground">Nothing added yet.</p>}
    {view?.instructions.split('\n').map((line, index) => line.trim() && <div key={index} className="mt-3 border-b pb-3 text-sm">
      {editing === index ? <><textarea aria-label="Edit knowledge" value={draft} onChange={(e) => setDraft(e.target.value)} className="w-full rounded border bg-background p-2" />
        <button disabled={busy} onClick={() => void update(index, draft)}>Save</button>{' '}
        <button disabled={busy} onClick={() => setEditing(null)}>Cancel</button></> : <><p className="whitespace-pre-wrap">{line}</p>
        <button disabled={busy} onClick={() => { setEditing(index); setDraft(line); }} className="mr-3 underline">Edit</button>
        <button disabled={busy} onClick={() => void update(index, '')} className="underline">Forget</button></>}
    </div>)}
    {view && view.entries.length > 0 && <p className="mt-4 text-sm"><a className="underline" href={`/app/project/?id=${encodeURIComponent(projectId)}`}>Manage knowledge files ({view.entries.length})</a></p>}
  </aside>;
}
