'use client';

// COPILOT-ABSORB — the one project pick before work starts outside a project (a goal on the first screen · a Practice goal):
// the projects that have a folder, the most recent first selected (src/copilot/entry.ts defaultEntryProject), and the
// #43073 doors «New project» / «Open a folder…» (NewProjectButton onProject — the new project is picked, nothing navigates).
import { useEffect, useMemo, useState } from 'react';
import { NewProjectButton } from '@/components/chat/NewProjectButton';
import { defaultEntryProject, type EntryProject } from '../../../../../src/copilot/entry';

export function ProjectPick({ projects, desktop, value, onChange }: { projects: readonly EntryProject[]; desktop: boolean; value: string; onChange: (id: string) => void }) {
  const [extra, setExtra] = useState<EntryProject[]>([]);
  const choices = useMemo(() => [...extra, ...projects.filter((p) => !extra.some((x) => x.id === p.id))].filter((p) => p.primaryFolder), [extra, projects]);
  useEffect(() => { if (!value) { const d = defaultEntryProject(projects); if (d) onChange(d.id); } }, [projects, value, onChange]);
  return (
    <div className="flex flex-wrap items-center gap-2" data-elanous-goal-project>
      <label className="text-xs font-medium" htmlFor="elanous-goal-project">Project</label>
      <select id="elanous-goal-project" value={value} onChange={(e) => onChange(e.target.value)} className="rounded border border-border bg-background px-2 py-1 text-xs">
        {!value && <option value="">Choose a project…</option>}
        {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <NewProjectButton desktop={desktop} variant="inline" onProject={(p) => { setExtra((x) => [{ id: p.id, name: p.name, primaryFolder: p.primaryFolder ?? null }, ...x]); onChange(p.id); }} />
    </div>
  );
}
