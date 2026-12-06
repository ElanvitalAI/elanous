'use client';

// COPILOT-ABSORB ① — the one ask before a goal runs (대표 12-06 18:1x · 18:2x): the conductor's draft checks, accepted with ⏎ or
// edited (remove one · add one line), and — only when the conversation has no project — one project pick (default = the most
// recent project · «New project» · «Open a folder…» through the same NewProjectButton doors). Rules = src/copilot/entry.ts.
// «Just chat» sends the line to the chat instead. Product text is English.
import { useEffect, useMemo, useRef, useState } from 'react';
import { NewProjectButton } from '@/components/chat/NewProjectButton';
import { acceptedChecks, checkLabel, defaultEntryProject, entryAsks, type EntryProject } from '../../../../../src/copilot/entry';
import type { CopilotCheck } from '../../../../../src/copilot/events';

export interface GoalDraftAccept { readonly projectId: string; readonly doneWhen: readonly CopilotCheck[] }

export function GoalDraftCard({ goal, draft, deliverable, projectId, projects, desktop, busy, error, onAccept, onChat }: {
  goal: string;
  draft: readonly CopilotCheck[];
  deliverable: string;
  /** The conversation's project (null = none → one pick). */
  projectId: string | null;
  projects: readonly EntryProject[];
  desktop: boolean;
  busy: boolean;
  error: string;
  onAccept: (accepted: GoalDraftAccept) => void;
  onChat: () => void;
}) {
  const asks = entryAsks(projectId);
  const [picked, setPicked] = useState<string>(() => projectId ?? defaultEntryProject(projects)?.id ?? '');
  const [extra, setExtra] = useState<EntryProject[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState('');
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { ref.current?.focus?.(); }, []);
  useEffect(() => { if (!picked && !projectId) setPicked(defaultEntryProject(projects)?.id ?? ''); }, [projects, picked, projectId]);
  const choices = useMemo(() => [...extra, ...projects.filter((p) => !extra.some((x) => x.id === p.id))], [extra, projects]);
  const checks = acceptedChecks(draft, removed, added ? [added] : []);
  const target = projectId ?? picked;
  const ready = !!target && !!checks && !busy;
  // one ⏎ = one start, even for two presses before the parent's «busy» renders (cleared when the parent says it is done)
  const accepted = useRef(false);
  useEffect(() => { if (!busy) accepted.current = false; }, [busy]);
  const accept = () => {
    if (!ready || !checks || accepted.current) return;
    accepted.current = true;
    onAccept({ projectId: target, doneWhen: checks });
  };
  // While the run is being started the line is spoken for: «Just chat» / Esc wait (one action, never a run AND a chat).
  const toChat = () => { if (!busy) onChat(); };
  // the added line is what blocks the start (without it the draft would start): it has no file to look at
  const noFileToCheck = !checks && !!added.trim() && acceptedChecks(draft, removed, []) !== null;

  return (
    <form ref={ref} tabIndex={-1} data-elanous-goal-draft data-goal-asks={asks.questions} aria-label="Goal checks"
      onSubmit={(e) => { e.preventDefault(); accept(); }}
      onKeyDown={(e) => {
        if (e.nativeEvent?.isComposing) return;
        if (e.key === 'Escape') { e.preventDefault(); toChat(); return; }
        // ⏎ on the card itself (it takes the focus when it opens) accepts the draft as it is
        if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); accept(); }
      }}
      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-sm outline-none">
      <p className="text-xs text-muted-foreground">Elanous will work on «{goal.length > 120 ? `${goal.slice(0, 119)}…` : goal}» until every check below passes{deliverable ? ` — you get: ${deliverable}` : ''}.</p>
      {asks.project && (
        <div className="flex flex-wrap items-center gap-2" data-elanous-goal-project>
          <label className="text-xs font-medium" htmlFor="elanous-goal-project">Project</label>
          <select id="elanous-goal-project" value={picked} onChange={(e) => setPicked(e.target.value)} className="rounded border border-border bg-background px-2 py-1 text-xs">
            {!picked && <option value="">Choose a project…</option>}
            {choices.filter((p) => p.primaryFolder).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <NewProjectButton desktop={desktop} variant="inline" onProject={(p) => { setExtra((x) => [{ id: p.id, name: p.name, primaryFolder: p.primaryFolder ?? null }, ...x]); setPicked(p.id); }} />
        </div>
      )}
      <ul className="space-y-1" data-elanous-goal-checks={draft.length - removed.length}>
        {draft.filter((c) => !removed.includes(c.id)).map((c) => (
          <li key={c.id} className="flex items-center gap-2" data-elanous-goal-check={c.id}>
            <span aria-hidden className="w-4 shrink-0 text-muted-foreground">○</span>
            <span className="min-w-0 flex-1">{checkLabel(c)}</span>
            <button type="button" aria-label={`Remove check ${checkLabel(c)}`} onClick={() => setRemoved((r) => [...r, c.id])} className="text-xs text-muted-foreground hover:text-foreground">✕</button>
          </li>
        ))}
      </ul>
      <input value={added} onChange={(e) => setAdded(e.target.value)} placeholder="Add a check (optional) — e.g. «The page has a contact form»"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent?.isComposing) { e.preventDefault(); accept(); } }}
        className="rounded border border-border bg-background px-2 py-1 text-xs" data-elanous-goal-add-check />
      {!checks && <p className="text-xs text-amber-600" data-elanous-goal-checks-empty>
        {noFileToCheck ? 'An added check needs a file to look at, and this draft names none. Remove the added line, or start with the draft as it is.' : 'Keep at least one check.'}
      </p>}
      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={!ready} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-40" data-elanous-goal-accept>
          {busy ? 'Starting…' : 'Start ⏎'}
        </button>
        <button type="button" onClick={toChat} disabled={busy} className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-40" data-elanous-goal-just-chat>Just chat instead</button>
      </div>
    </form>
  );
}
