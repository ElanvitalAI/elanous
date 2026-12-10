'use client';

// COPILOT-ABSORB ④ (대표 12-06 18:1x · KD-PRACTICE-SIMPLE-TRACKS · 경동기획 01-04 실습) — the Practice goals as one row on the first
// screen (was: the Copilot page). A card = one 10-minute goal of a track (MICE · Design · Management & site support); pressing
// it asks the one thing it needs — the project whose folder gets the practice files (files already there are kept) — then
// the run starts there and its chat opens (the Elan stage blooms). Data = GET /v1/copilot/practice; no tracks = no row.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ProjectPick } from '@/components/goal/ProjectPick';
import { practiceTracks, startPractice, type PracticeTrack } from '@/lib/goal-entry';
import type { DaemonClient } from '@/lib/daemon-client';
import type { EntryProject } from '../../../../../src/copilot/entry';

export function PracticeRow({ client, projects, desktop, busy, onStarted }: {
  client: Pick<DaemonClient, 'fetchJson'>;
  projects: readonly EntryProject[];
  desktop: boolean;
  busy: boolean;
  onStarted: (projectId: string) => void;
}) {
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
  const start = async () => {
    if (!chosen || !project || starting || busy || inFlight.current) return;
    inFlight.current = true; // one start per press, even for two ⏎ before the next render
    setStarting(true); setError('');
    const got = await startPractice(client, chosen.id, project);
    inFlight.current = false;
    setStarting(false);
    // started: the form closes at once (nothing left to press twice while the project's chat opens); refused: say why
    if (got.ok) { setChosen(null); setProject(''); onStarted(project); return; }
    setError(`Practice not started: ${got.message}`);
  };
  return (
    <section aria-label="Practice" data-elanous-practice-row={tracks.length} className="flex flex-col gap-1.5">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Practice</h2>
      <div className="flex flex-wrap gap-2">
        {groups.map((g) => tracks.filter((t) => t.track === g).map((t) => (
          <button key={t.id} type="button" disabled={busy || starting} title={t.goal} onClick={() => { if (chosen?.id !== t.id) setProject(''); setChosen(t); setError(''); }}
            aria-pressed={chosen?.id === t.id} data-elanous-practice-track={t.id} data-practice-group={g}
            className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left text-sm hover:bg-muted/40 disabled:opacity-50 ${chosen?.id === t.id ? 'border-primary' : 'border-border'}`}>
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{g}</span>
            <span className="font-medium">{t.label}</span>
            <span className="text-xs text-muted-foreground">{t.minutes} min · {t.checks} checks</span>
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
          <ProjectPick projects={projects} desktop={desktop} value={project} onChange={setProject} />
          {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={!project || starting || busy} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-40" data-elanous-practice-go>
              {starting ? 'Starting…' : 'Start ⏎'}
            </button>
            <button type="button" disabled={starting} onClick={() => { setChosen(null); setProject(''); }} className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-40">Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
