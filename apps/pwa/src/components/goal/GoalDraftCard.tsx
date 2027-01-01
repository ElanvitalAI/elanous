'use client';

// COPILOT-ABSORB ① — the one ask before a goal runs (대표 12-06 18:1x · 18:2x): the conductor's draft checks, accepted with ⏎ or
// edited (remove one · add one line), and — only when the conversation has no project — one project pick (default = the most
// recent project · «New project» · «Open a folder…» through the same NewProjectButton doors). Rules = src/copilot/entry.ts.
// «Just chat» sends the line to the chat instead. With no project on this computer, Start makes one named after the request.
// The words are in the language of the device (lib/screen-words.ts); the checks the conductor wrote stay as written.
import { useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { createProjectForLine, projectNameForLine, sayNoProject } from '@/lib/new-project';
import { useWords, type Words } from '@/lib/screen-words';
import { ProjectPick } from './ProjectPick';
import { acceptedChecks, checkLabel, defaultEntryProject, entryAsks, type EntryProject } from '../../../../../src/copilot/entry';
import { goalFailureWords } from '../../../../../src/copilot/run-words';
import type { CopilotCheck } from '../../../../../src/copilot/events';

/** What a check asks, in the language of the device. A question the conductor wrote is shown as written. */
function checkWords(c: CopilotCheck, t: Words): string {
  if (c.kind === 'file') return c.contains ? t('{file} contains «{words}»', { file: c.path, words: c.contains }) : t('{file} exists', { file: c.path });
  return checkLabel(c);
}

export interface GoalDraftAccept { readonly projectId: string; readonly doneWhen: readonly CopilotCheck[]; readonly projectName?: string }

export function GoalDraftCard({ goal, name = goal, draft, deliverable, projectId, projects, desktop, busy, error, onAccept, onChat }: {
  goal: string;
  /** What a new folder is named after, when the goal has a name of its own. */
  name?: string;
  draft: readonly CopilotCheck[];
  deliverable: string;
  /** The conversation's project (null = none → one pick). */
  projectId: string | null;
  projects: readonly EntryProject[];
  desktop: boolean;
  busy: boolean;
  /** Why the start was refused (sorted into plain words here). */
  error: string;
  /** `projectName` comes with a project made just now for this goal. */
  onAccept: (accepted: GoalDraftAccept) => void;
  onChat: () => void;
}) {
  const { client } = useDaemon();
  const t = useWords();
  const asks = entryAsks(projectId);
  const [picked, setPicked] = useState<string>(() => projectId ?? defaultEntryProject(projects)?.id ?? '');
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState('');
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { ref.current?.focus?.(); }, []);
  const checks = acceptedChecks(draft, removed, added ? [added] : []);
  const target = projectId ?? picked;
  // A computer with no project yet (the first thing a person asks): starting makes the folder. It never blocks the start.
  const newName = !target && !defaultEntryProject(projects) ? projectNameForLine(name) : null;
  const [making, setMaking] = useState(false);
  const [makeError, setMakeError] = useState('');
  const waiting = busy || making;
  const ready = (!!target || !!newName) && !!checks && !waiting;
  // one ⏎ = one start, even for two presses before the parent's «busy» renders (cleared when the parent says it is done)
  const accepted = useRef(false);
  useEffect(() => { if (!busy) accepted.current = false; }, [busy]);
  const accept = () => {
    if (!ready || !checks || accepted.current) return;
    accepted.current = true;
    if (target) { onAccept({ projectId: target, doneWhen: checks }); return; }
    setMaking(true); setMakeError('');
    void createProjectForLine(client, name).then((made) => {
      setMaking(false);
      if (!made.ok) { accepted.current = false; setMakeError(sayNoProject(t, made)); return; }
      setPicked(made.project.id); // a second try after a refused start uses this folder, not another new one
      onAccept({ projectId: made.project.id, doneWhen: checks, projectName: made.project.name });
    });
  };
  // While the run is being started the line is spoken for: «Just chat» / Esc wait (one action, never a run AND a chat).
  const toChat = () => { if (!waiting) onChat(); };
  // the added line is what blocks the start (without it the draft would start): it has no file to look at
  const noFileToCheck = !checks && !!added.trim() && acceptedChecks(draft, removed, []) !== null;

  return (
    <form ref={ref} tabIndex={-1} data-elanous-goal-draft data-goal-asks={asks.questions} aria-label={t('Goal checks')}
      onSubmit={(e) => { e.preventDefault(); accept(); }}
      onKeyDown={(e) => {
        if (e.nativeEvent?.isComposing) return;
        if (e.key === 'Escape') { e.preventDefault(); toChat(); return; }
        // ⏎ on the card itself (it takes the focus when it opens) accepts the draft as it is
        if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); accept(); }
      }}
      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-sm outline-none">
      <p className="text-xs text-muted-foreground">{t(deliverable ? 'Elanous will work on «{goal}» until every check below passes — you get: {result}.' : 'Elanous will work on «{goal}» until every check below passes.', { goal: goal.length > 120 ? `${goal.slice(0, 119)}…` : goal, result: deliverable })}</p>
      {asks.project && <ProjectPick projects={projects} desktop={desktop} value={picked} onChange={setPicked} {...(newName ? { newName } : {})} />}
      <ul className="space-y-1" data-elanous-goal-checks={draft.length - removed.length}>
        {draft.filter((c) => !removed.includes(c.id)).map((c) => (
          <li key={c.id} className="flex items-center gap-2" data-elanous-goal-check={c.id}>
            <span aria-hidden className="w-4 shrink-0 text-muted-foreground">○</span>
            <span className="min-w-0 flex-1">{checkWords(c, t)}</span>
            <button type="button" aria-label={t('Remove check {check}', { check: checkWords(c, t) })} onClick={() => setRemoved((r) => [...r, c.id])} className="text-xs text-muted-foreground hover:text-foreground">✕</button>
          </li>
        ))}
      </ul>
      <input value={added} onChange={(e) => setAdded(e.target.value)} placeholder={t('Add a check (optional) — e.g. «The page has a contact form»')}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent?.isComposing) { e.preventDefault(); accept(); } }}
        className="rounded border border-border bg-background px-2 py-1 text-xs" data-elanous-goal-add-check />
      {!checks && <p className="text-xs text-amber-600" data-elanous-goal-checks-empty>
        {t(noFileToCheck ? 'An added check needs a file to look at, and this draft names none. Remove the added line, or start with the draft as it is.' : 'Keep at least one check.')}
      </p>}
      {(error || makeError) && <p role="alert" className="text-xs text-rose-600">{error ? `${t('It could not start.')} ${t(goalFailureWords(error))}` : makeError}</p>}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={!ready} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-40" data-elanous-goal-accept>
          {waiting ? t('Starting…') : t('Start ⏎')}
        </button>
        <button type="button" onClick={toChat} disabled={waiting} className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-40" data-elanous-goal-just-chat>{t('Just chat instead')}</button>
      </div>
    </form>
  );
}
