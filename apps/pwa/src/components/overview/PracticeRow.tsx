'use client';

// COPILOT-ABSORB ④ (대표 12-06 18:1x · KD-PRACTICE-SIMPLE-TRACKS · 고객사 01-04 실습) — the Practice goals as one row on the first
// screen (was: the Copilot page). A card = one 10-minute goal of a track (MICE · Design · Management & site support); pressing
// it asks the one thing it needs — the project whose folder gets the practice files (files already there are kept) — then
// the run starts there and its chat opens (the Elan stage blooms). Data = GET /v1/copilot/practice; no tracks = no row.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ProjectPick } from '@/components/goal/ProjectPick';
import { practiceTracks, startPractice, type PracticeTrack, type StartedGoal } from '@/lib/goal-entry';
import { createProjectForLine, projectNameForLine } from '@/lib/new-project';
import { useWords } from '@/lib/screen-words';
import type { DaemonClient } from '@/lib/daemon-client';
import { goalFailureWords } from '../../../../../src/copilot/run-words';
import { defaultEntryProject, type EntryProject } from '../../../../../src/copilot/entry';

export function PracticeRow({ client, projects, desktop, busy, onStarted }: {
  client: Pick<DaemonClient, 'fetchJson' | 'fetchResponse'>;
  projects: readonly EntryProject[];
  desktop: boolean;
  busy: boolean;
  /** `name` comes with a project made just now for it. */
  onStarted: (started: StartedGoal, name?: string) => void;
}) {
  const t = useWords();
  const [tracks, setTracks] = useState<PracticeTrack[]>([]);
  const [chosen, setChosen] = useState<PracticeTrack | null>(null);
  const [project, setProject] = useState('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void practiceTracks(client).then(setTracks); }, [client]);
  // the start form takes the focus when a card is chosen, so the next ⏎ starts it (once) instead of pressing the card again
  const formRef = useRef<HTMLFormElement>(null);
  const inFlight = useRef(false);
  useEffect(() => { if (chosen) formRef.current?.focus?.(); }, [chosen]);
  const groups = useMemo(() => [...new Set(tracks.map((t) => t.track))], [tracks]);
  if (!tracks.length) return null;
  // A computer with no project yet: starting makes one named after the practice, so nothing blocks the start.
  const newName = chosen && !project && !defaultEntryProject(projects) ? projectNameForLine(chosen.label) : null;
  const start = async () => {
    if (!chosen || (!project && !newName) || starting || busy || inFlight.current) return;
    inFlight.current = true; // one start per press, even for two ⏎ before the next render
    setStarting(true); setError('');
    let projectId = project;
    let name: string | undefined;
    if (!projectId) {
      const made = await createProjectForLine(client, chosen.label);
      if (!made.ok) { inFlight.current = false; setStarting(false); setError(made.message); return; }
      projectId = made.project.id;
      name = made.project.name;
      setProject(projectId);
    }
    const got = await startPractice(client, chosen.id, projectId);
    inFlight.current = false;
    setStarting(false);
    // started: the form closes at once (nothing left to press twice while the project's chat opens); refused: say why
    if (got.ok) { setChosen(null); setProject(''); onStarted({ run: got.run, goal: chosen.goal, projectId, practice: chosen.id }, name); return; }
    setError(`${t('It could not start.')} ${t(goalFailureWords(got.message))}`);
  };
  return (
    <section aria-label="Practice" data-elanous-practice-row={tracks.length} className="flex flex-col gap-1.5">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Practice</h2>
      <div className="flex flex-wrap gap-2">
        {groups.map((g) => tracks.filter((row) => row.track === g).map((row) => (
          <button key={row.id} type="button" disabled={busy || starting} title={row.goal} onClick={() => { if (chosen?.id !== row.id) setProject(''); setChosen(row); setError(''); }}
            aria-pressed={chosen?.id === row.id} data-elanous-practice-track={row.id} data-practice-group={g}
            className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left text-sm hover:bg-muted/40 disabled:opacity-50 ${chosen?.id === row.id ? 'border-primary' : 'border-border'}`}>
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{g}</span>
            <span className="font-medium">{row.label}</span>
            <span className="text-xs text-muted-foreground">{row.minutes} min · {row.checks} checks</span>
          </button>
        )))}
      </div>
      {chosen && (
        <form ref={formRef} tabIndex={-1} data-elanous-practice-start={chosen.id} onSubmit={(e) => { e.preventDefault(); void start(); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { e.preventDefault(); if (!starting) { setChosen(null); setProject(''); } return; }
            if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); void start(); }
          }}
          className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-sm outline-none">
          <p className="text-xs text-muted-foreground">«{chosen.goal}» — the practice files go into the project&apos;s folder (files already there are kept). An empty project is best.</p>
          <ProjectPick projects={projects} desktop={desktop} value={project} onChange={setProject} {...(newName ? { newName } : {})} />
          {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={(!project && !newName) || starting || busy} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-40" data-elanous-practice-go>
              {starting ? t('Starting…') : t('Start ⏎')}
            </button>
            <button type="button" disabled={starting} onClick={() => { setChosen(null); setProject(''); }} className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-40">{t('Cancel')}</button>
          </div>
        </form>
      )}
    </section>
  );
}
