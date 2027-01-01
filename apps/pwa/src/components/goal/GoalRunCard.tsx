'use client';

// GOAL-RUN-SAYS — a goal started from the chat says how it goes, in the chat it runs in: «making it», made, needs an answer, or why it
// did not work with «Try again». Before, the goal card closed and an empty chat was left, also when the run died in its first second.
// It reads the run's own ledger (GET /v1/copilot/runs/<run>/events), so a reload or a reopened chat shows the same.
import { useEffect, useMemo, useState } from 'react';
import { copilotView } from '../../../../../src/copilot/copilot-view';
import type { CopilotCheck } from '../../../../../src/copilot/event-schema';
import { goalRunSaid } from '../../../../../src/copilot/run-words';
import { COPILOT_RUNS_PATH, liveCopilotSource } from '@/lib/copilot-source';
import type { DaemonClient } from '@/lib/daemon-client';
import { closeGoalRun, lastGoalRun, rememberGoalRun, startAgain, type StartedGoal } from '@/lib/goal-entry';
import { useWords } from '@/lib/screen-words';
import { StageNeedsYouCard } from '@/components/stage/StageShared';
import { MadeFileView, canShow } from './MadeFileView';
import { isPicture } from '@/lib/made-page';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';

const POLL_MS = 1500;

/** The checks this run was held to, from its own ledger. */
export function checksOf(events: readonly unknown[]): readonly CopilotCheck[] {
  const clarified = [...events].reverse().find((e): e is { doneWhen: CopilotCheck[] } => (e as { type?: unknown }).type === 'clarified' && Array.isArray((e as { doneWhen?: unknown }).doneWhen));
  return clarified?.doneWhen ?? [];
}

export function GoalRunCard({ client, started, onAgain, onClose }: {
  client: Pick<DaemonClient, 'fetchJson' | 'fetchResponse'>;
  started: StartedGoal;
  onAgain: (next: StartedGoal) => void;
  onClose: () => void;
}) {
  const t = useWords();
  const source = useMemo(() => liveCopilotSource(client), [client]);
  const [events, setEvents] = useState<unknown[]>([]);
  const [state, setState] = useState<{ active: boolean; error: string | null } | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [open, setOpen] = useState(false);
  const [unsent, setUnsent] = useState(false);
  useEffect(() => {
    let off = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let after = 0;
    setEvents([]); setState(null); setGone(false); setRefused(false);
    const read = async (): Promise<void> => {
      const got = await source.events(started.run, after);
      if (off) return;
      if (got.kind === 'ok') {
        const fresh = got.value.events;
        after = Math.max(after, ...fresh.map((e) => Number((e as { seq?: unknown }).seq) || 0));
        if (fresh.length) setEvents((old) => [...old, ...fresh]);
        setState({ active: got.value.active, error: got.value.error });
        if (!got.value.active) return;
      } else if (got.kind === 'error' && /run-not-found|\b404\b/.test(got.message)) { setGone(true); return; }
      timer = setTimeout(() => void read(), POLL_MS);
    };
    void read();
    return () => { off = true; if (timer) clearTimeout(timer); };
  }, [source, started.run]);
  const view = useMemo(() => copilotView(events), [events]);
  if (gone) return null;
  // Until the first answer the run is only known to be started.
  const said = goalRunSaid(view, state ?? { active: true, error: null });
  // A run that waits for an answer is still running: it can be stopped.
  const over = said.state !== 'working' && !(said.state === 'asks' && state?.active);
  const again = async (): Promise<void> => {
    if (busy) return;
    setBusy(true); setRefused(false);
    // a run found on the computer (lastGoalRun) has its checks in its own ledger
    const next = await startAgain(client, 'practice' in started || started.doneWhen.length > 0 ? started
      : { ...started, doneWhen: checksOf(events), deliverable: view.deliverable ?? '' });
    setBusy(false);
    if (next) onAgain(next); else setRefused(true);
  };
  // A run that ended early may have left files: the person hears of them, and that nobody looked at them to the end.
  const made = over && said.state !== 'asks' ? view.shelf : [];
  const files = made.slice(0, 5).map((item) => item.artifact.path);
  // The file manager shows the made file inside its folder; the folder alone would be shown from outside, in its parent.
  const home = view.goal?.workdir ?? '';
  const slash = home.includes('\\') ? '\\' : '/';
  const inFolder = files[0] ? `${home.replace(/[\\/]+$/, '')}${slash}${files[0].split('/').join(slash)}` : home;
  // «Look at it» opens the page itself; without a page, the newest file that can be shown here.
  const shown = made.filter((item) => item.artifact.preview && canShow(item.artifact.path, item.artifact.mime));
  const fileOf = (seq: number) => client.fetchResponse(`${COPILOT_RUNS_PATH}/${encodeURIComponent(started.run)}/preview?seq=${seq}`);
  const best = shown.find((item) => /(?:^|\/)index\.html?$/i.test(item.artifact.path)) ?? shown.find((item) => /\.html?$/i.test(item.artifact.path)) ?? shown[0];
  return (
    <section aria-label={t('What you asked for')} data-elanous-goal-run={said.state} role={said.state === 'failed' ? 'alert' : 'status'}
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3 text-sm">
      <p className="break-words text-xs text-muted-foreground">«{started.goal.length > 120 ? `${started.goal.slice(0, 119)}…` : started.goal}»</p>
      <p className={said.state === 'failed' ? 'font-medium text-rose-600' : 'font-medium'}>{t(said.title)}</p>
      {said.line && <p className="text-xs text-muted-foreground">{t(said.line, said.values)}</p>}
      {said.state === 'asks' && view.needsYou.filter((ask) => ask.card).slice(-1).map((ask) => <StageNeedsYouCard key={ask.card} ask={ask} source={source} onSent={() => setUnsent(false)} onError={() => setUnsent(true)} hideWhy />)}
      {unsent && <p role="alert" className="text-xs text-rose-600">{t('Your answer was not sent. Try again.')}</p>}
      {files.length > 0 && said.state !== 'made' && <p className="text-xs text-muted-foreground">{t('This much is there. It was not checked to the end.')}</p>}
      {files.length > 0 && <p className="break-all text-xs" data-elanous-goal-run-files={files.length}>{files.join(' · ')}</p>}
      {(said.state === 'made' || files.length > 0) && view.goal && <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 break-all">{t('It is in {folder}', { folder: view.goal.workdir.split(/[\\/]/).filter(Boolean).at(-1) ?? view.goal.workdir })}</span>
        {typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent ?? '') && <button type="button" data-elanous-goal-run-folder onClick={() => { window.open(`elanous://show-folder?path=${encodeURIComponent(inFolder)}`, '_blank'); }}
          className="shrink-0 rounded-md border border-border px-2 py-0.5 hover:bg-muted">{t('Open the folder')}</button>}
      </p>}
      {refused && <p role="alert" className="text-xs text-rose-600">{t('It could not start.')}</p>}
      <div className="flex gap-2">
        {!over && <button type="button" onClick={() => void source.cancel(started.run)} data-elanous-goal-run-stop
          className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted">{t('Stop')}</button>}
        {(said.state === 'failed' || said.state === 'stopped') && <button type="button" disabled={busy} onClick={() => void again()} data-elanous-goal-run-again
          className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-40">{busy ? t('Starting…') : t('Try again')}</button>}
        {best && <button type="button" onClick={() => setOpen(true)} data-elanous-goal-run-open
          className={said.state === 'made' ? 'rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground' : 'rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted'}>{t('Look at it')}</button>}
        {over && <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted" data-elanous-goal-run-close>{t('Close')}</button>}
      </div>
      {open && best && <MadeFileView name={best.artifact.path} onClose={() => setOpen(false)}
        load={() => fileOf(best.seq)} own={{ page: best.artifact.path, read: async (path) => {
          const item = view.shelf.find((file) => file.artifact.path === path && file.artifact.preview);
          if (item) return fileOf(item.seq);
          return isPicture(path) ? client.fetchResponse(`${COPILOT_RUNS_PATH}/${encodeURIComponent(started.run)}/preview?picture=${encodeURIComponent(path)}`) : null;
        } }} />}
    </section>
  );
}

/** The goal this conversation started, kept on the device; a new try takes its place. `lookFor` = this conversation is empty and
 *  started none: the newest run of that project (null = of any project, the last day) is shown again. */
export function ChatGoalRun({ client, sessionId, first, lookFor }: {
  client: Pick<DaemonClient, 'fetchJson' | 'fetchResponse'>; sessionId: string; first: StartedGoal | null; lookFor?: { readonly project: string | null };
}) {
  const [started, setStarted] = useState<StartedGoal | null>(first);
  const looking = !first && lookFor !== undefined;
  const project = lookFor?.project ?? null;
  useEffect(() => {
    setStarted(first);
    if (!looking) return;
    let off = false;
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    void lastGoalRun(client, storage, project).then((found) => { if (!off) setStarted(found); });
    return () => { off = true; };
  }, [client, first, sessionId, looking, project]);
  if (!started) return null;
  const keep = (next: StartedGoal | null): void => {
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    if (!next) closeGoalRun(storage, started.run);
    rememberGoalRun(storage, sessionId, next);
    setStarted(next);
  };
  return <div className="mx-4 mb-2"><GoalRunCard client={client} started={started} onAgain={keep} onClose={() => keep(null)} /></div>;
}
