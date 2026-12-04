'use client';

// DESKTOP-COPILOT-VIEW — one goal and one folder → the conductor (COPILOT-GOAL-CONDUCTOR) drives Elanous or external CLIs until the
// done-when holds on the files. Goal box · done-when (checked against the files) · live plan (parts · which body · way in) ·
// interactions (briefs · handoffs · steers · replies) · results shelf (preview copies) · Needs you (one card, every question) ·
// the end line. Everything on screen is folded by `copilotView` (src/copilot/copilot-view.ts) from the conductor's own event
// stream (schema v1); the members list is the state DESKTOP-STAGE-ON-PANES draws over the pane grid.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { pickFolderFromShell } from '@/lib/desktop-utilities';
import { liveCopilotSource, readCopilotFolder, writeCopilotFolder, type CopilotPracticeRow, type CopilotRunRow, type CopilotSource } from '@/lib/copilot-source';
import {
  answerNote, copilotView, memberLabel, BODY_LABEL, EMPTY_COPILOT_VIEW,
  type CopilotAsk, type CopilotMember, type CopilotPartStatus, type CopilotShelfItem, type CopilotTimelineRow,
} from '../../../../../src/copilot/copilot-view';

/** While a run is live the page reads new events this often (only while visible). */
const LIVE_READ_MS = 1500;

const STATUS_WORD: Record<CopilotPartStatus, string> = { waiting: 'Waiting', running: 'Working', checking: 'Checking', done: 'Done', retry: 'Trying again', failed: 'Failed' };
const STATUS_TOKEN: Record<string, string> = {
  running: 'var(--status-running)', checking: 'var(--status-running)', 'needs-you': 'var(--status-need)', retry: 'var(--status-need)',
  failed: 'var(--status-need)', done: 'var(--status-ok)', idle: 'var(--status-idle)', waiting: 'var(--status-idle)',
};

export function CopilotView({ source: injected }: { source?: CopilotSource }) {
  const { client } = useDaemon();
  const source = useMemo(() => injected ?? liveCopilotSource(client), [injected, client]);
  const [service, setService] = useState<'checking' | 'up' | 'unavailable'>('checking');
  const [runs, setRuns] = useState<CopilotRunRow[]>([]);
  const [run, setRun] = useState<string | null>(null);
  const [lines, setLines] = useState<unknown[]>([]);
  const [active, setActive] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [goal, setGoal] = useState('');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [practice, setPractice] = useState<CopilotPracticeRow[]>([]);
  const lastSeq = useRef(0);
  const view = useMemo(() => (lines.length ? copilotView(lines) : EMPTY_COPILOT_VIEW), [lines]);
  // Interactions show what was said (briefs · handoffs · steers · replies); a body's tool and progress lines fold behind one toggle.
  const [allTalk, setAllTalk] = useState(false);
  const said = view.timeline.filter((t) => !QUIET_KINDS.has(t.kind));
  const timeline = allTalk ? view.timeline : said;
  const hiddenTalk = view.timeline.length - said.length;

  useEffect(() => { setFolder(readCopilotFolder()); }, []);

  const loadRuns = useCallback(async () => {
    const got = await source.runs();
    if (got.kind === 'unavailable') { setService('unavailable'); return; }
    if (got.kind === 'error') { setService('up'); setMessage(`Earlier goals could not be read (${got.message}).`); return; }
    setService('up');
    setRuns(got.value);
    setRun((current) => current ?? got.value[0]?.run ?? null);
  }, [source]);
  useEffect(() => { void loadRuns(); }, [loadRuns]);
  useEffect(() => { void source.practice().then((got) => { if (got.kind === 'ok') setPractice(got.value); }); }, [source]);

  const follow = useCallback(async (id: string) => {
    const got = await source.events(id, lastSeq.current);
    if (got.kind !== 'ok') { if (got.kind === 'error') setMessage(`The run could not be read (${got.message}).`); return; }
    if (got.value.events.length) {
      lastSeq.current = Math.max(lastSeq.current, ...got.value.events.map((e) => (e as { seq?: number }).seq ?? 0));
      setLines((prev) => [...prev, ...got.value.events]);
    }
    setActive(got.value.active);
    setRunError(got.value.error);
  }, [source]);

  useEffect(() => {
    lastSeq.current = 0;
    setLines([]); setActive(false); setRunError(null);
    if (run) void follow(run);
  }, [run, follow]);
  const live = active || (view.goal !== null && view.finished === null && runError === null);
  useEffect(() => {
    if (!run || !live) return undefined;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void follow(run);
    }, LIVE_READ_MS);
    return () => clearInterval(timer);
  }, [run, live, follow]);
  useEffect(() => { if (view.finished) void loadRuns(); }, [view.finished, loadRuns]);

  const start = async (practiceId?: string) => {
    if (practiceId && !folder.trim()) { setMessage('Choose a folder for the practice files first — an empty folder is best.'); return; }
    if ((!practiceId && !goal.trim()) || !folder.trim() || busy) return;
    setBusy(true); setMessage('');
    const got = practiceId ? await source.startPractice(practiceId, folder.trim()) : await source.start(goal.trim(), folder.trim());
    setBusy(false);
    if (got.kind === 'ok') {
      writeCopilotFolder(folder.trim());
      if (!practiceId) setGoal('');
      setRun(got.value.run);
      setActive(true);
      void loadRuns();
    } else if (got.kind === 'unavailable') setService('unavailable');
    else setMessage(practiceId ? `Practice not started: ${got.message}` : `Not started: ${got.message} Your goal is still in the box.`);
  };
  // DESKTOP-COPILOT-FOLDER-PICK — the desktop window asks the shell for a folder (native dialog · utility-folder-pick.ts):
  // on Windows the shell hands back the folder as the WSL daemon sees it (C:\… → /mnt/c/…); a typed Windows path is mapped
  // the same way by the daemon door (src/copilot/folder.ts daemonFolderFromInput).
  const shell = useDesktopShell();
  const chooseFolder = async () => {
    const picked = await pickFolderFromShell('copilot');
    if (picked) { setFolder(picked); setMessage(''); } else setMessage('No folder chosen.');
  };
  const stop = async () => {
    if (!run) return;
    const got = await source.cancel(run);
    if (got.kind === 'error') setMessage(`Could not stop it (${got.message}).`);
  };

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-4 p-6" data-elanous-copilot={service}>
      <header>
        <h1 className="text-xl font-semibold">Copilot</h1>
        <p className="text-sm text-muted-foreground">Give one goal and the folder it works in. Elanous turns it into checks it can verify on the files, plans the parts, hands each to Elanous, Codex, Claude Code or Antigravity, and keeps going until every check passes.</p>
      </header>

      <form className="flex flex-col gap-2 rounded-lg border border-border p-3" onSubmit={(e) => { e.preventDefault(); void start(); }} data-elanous-copilot-goal-box>
        <textarea aria-label="Goal" value={goal} onChange={(e) => setGoal(e.target.value)} disabled={service === 'unavailable'} rows={2}
          placeholder="What should be done? e.g. «Write a one-page README for this folder with a usage example»"
          className="min-w-0 resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm" />
        <div className="flex flex-wrap gap-2">
          <input aria-label="Folder" value={folder} onChange={(e) => setFolder(e.target.value)} disabled={service === 'unavailable'}
            placeholder={'Folder, e.g. C:\\Users\\you\\practice or /Users/you/projects/site (a plain folder is fine — no Git needed)'}
            className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs" />
          {shell.desktop && (
            <button type="button" onClick={() => void chooseFolder()} disabled={busy || service === 'unavailable'} data-elanous-copilot-choose-folder
              className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted/40 disabled:opacity-50">Choose…</button>
          )}
          <button type="submit" disabled={!goal.trim() || !folder.trim() || busy || service === 'unavailable'}
            className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50">{busy ? 'Starting…' : 'Start'}</button>
        </div>
      </form>

      {practice.length > 0 && service !== 'unavailable' && (
        <section aria-label="Practice" className="flex flex-col gap-1.5" data-elanous-copilot-practice>
          <p className="text-xs text-muted-foreground">Practice — short goals per track; pick one. The sample files go into the folder above (files already there are kept).</p>
          {[...new Set(practice.map((t) => t.track))].map((track) => (
            <div key={track} className="flex flex-wrap items-center gap-2" data-elanous-copilot-practice-group={track}>
              <span className="w-full text-xs font-medium sm:w-auto">{track}</span>
              {practice.filter((t) => t.track === track).map((t) => (
                <button key={t.id} type="button" onClick={() => void start(t.id)} disabled={busy} title={t.goal}
                  className="flex flex-col items-start rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-muted/40 disabled:opacity-50"
                  data-elanous-copilot-practice-track={t.id}>
                  <span className="font-medium">{t.label}</span>
                  <span className="text-xs text-muted-foreground">{t.minutes} min · {t.checks} checks</span>
                </button>
              ))}
            </div>
          ))}
        </section>
      )}

      {service === 'unavailable' && (
        <p role="status" data-elanous-copilot-unavailable className="rounded-lg border border-border bg-muted/30 p-4 text-sm">
          This Elanous does not offer Copilot yet. Update Elanous, then come back.
        </p>
      )}
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}

      {runs.length > 1 && (
        <nav aria-label="Earlier goals" className="flex flex-wrap gap-1.5 text-xs" data-elanous-copilot-runs>
          {runs.map((r) => (
            <button key={r.run} type="button" onClick={() => setRun(r.run)} aria-current={r.run === run ? 'true' : undefined}
              className={`max-w-[18rem] truncate rounded-full border px-2.5 py-1 ${r.run === run ? 'border-primary' : 'border-border text-muted-foreground'}`}>
              {r.verdict === 'done' ? '✓ ' : r.active ? '● ' : r.verdict ? '✋ ' : ''}{r.goal ?? r.run}
            </button>
          ))}
        </nav>
      )}

      {runError && !view.goal && (
        <p role="alert" className="rounded-lg border p-3 text-sm" style={{ borderColor: 'var(--status-need)' }} data-elanous-copilot-error>
          This goal could not start: {runError}
        </p>
      )}

      {view.needsYou.length > 0 && <NeedsYou asks={view.needsYou} source={source} onSent={() => run && void follow(run)} onError={setMessage} />}

      {view.goal && (
        <>
          <section className="flex flex-wrap items-start gap-3 rounded-lg border border-border p-3" data-elanous-copilot-head>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium" data-elanous-copilot-goal>{view.goal.goal}</p>
              <p className="truncate font-mono text-xs text-muted-foreground">{view.goal.workdir} · {view.goal.git ? 'Git folder' : 'plain folder'}</p>
              {view.deliverable && <p className="mt-1 text-xs text-muted-foreground">Deliverable: {view.deliverable}</p>}
            </div>
            {live && view.finished === null && (
              <button type="button" onClick={() => void stop()} className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted">Stop</button>
            )}
          </section>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
            <div className="flex min-w-0 flex-col gap-4">
              <section aria-label="Done when" data-elanous-copilot-donewhen>
                <div className="mb-2 flex items-baseline gap-2">
                  <h2 className="text-sm font-medium">Done when</h2>
                  <span className="text-xs text-muted-foreground" data-elanous-copilot-progress>{view.progress.done} of {view.progress.total} checks pass</span>
                </div>
                <div className="mb-2 h-1.5 overflow-hidden rounded bg-muted" aria-hidden>
                  <div className="h-full transition-all" style={{ width: `${view.progress.total ? (100 * view.progress.done) / view.progress.total : 0}%`, background: 'var(--status-ok)' }} />
                </div>
                <ul className="space-y-1 text-sm">
                  {view.doneWhen.map((d) => (
                    <li key={d.id} className="flex gap-2" data-elanous-copilot-check={d.ok === null ? 'open' : d.ok ? 'pass' : 'fail'}>
                      <span aria-hidden className="w-4 shrink-0" style={{ color: d.ok === false ? 'var(--status-need)' : d.ok ? 'var(--status-ok)' : undefined }}>{d.ok === null ? '○' : d.ok ? '✓' : '✗'}</span>
                      <span className="min-w-0 flex-1">{d.label}{d.ok === false && d.detail && <span className="block text-xs text-muted-foreground">{d.detail}</span>}</span>
                    </li>
                  ))}
                </ul>
              </section>

              <section aria-label="Plan" data-elanous-copilot-plan>
                <h2 className="mb-2 text-sm font-medium">Plan</h2>
                {view.plan.length === 0 && <p className="text-sm text-muted-foreground">Planning…</p>}
                <ol className="divide-y divide-border rounded-lg border border-border">
                  {view.plan.map((p) => (
                    <li key={p.id} className="flex items-center gap-2 px-3 py-2 text-sm" data-elanous-copilot-part={p.status}>
                      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_TOKEN[p.status] }} />
                      <span className="min-w-0 flex-1">{p.title}<span className="block text-xs text-muted-foreground">{p.kind}{p.dependsOn.length ? ` · after ${p.dependsOn.join(', ')}` : ''}</span></span>
                      <span className="shrink-0 text-right text-xs text-muted-foreground">
                        {p.body ? BODY_LABEL[p.body] : 'Not assigned'}{p.attempt > 1 ? ` · try ${p.attempt}` : ''}
                        <span className="block">{STATUS_WORD[p.status]}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              </section>

              {view.members.length > 0 && (
                <section aria-label="Working on it" data-elanous-copilot-members>
                  <h2 className="mb-2 text-sm font-medium">Working on it</h2>
                  <ul className="grid gap-2 sm:grid-cols-2">{view.members.map((m) => <MemberCard key={m.body} member={m} />)}</ul>
                </section>
              )}
            </div>

            <div className="flex min-w-0 flex-col gap-4">
              <section aria-label="Results" data-elanous-copilot-shelf>
                <h2 className="mb-2 text-sm font-medium">Results</h2>
                {view.shelf.length === 0 && <p className="text-sm text-muted-foreground">Files appear here as they are made.</p>}
                <ul className="grid gap-2">
                  {view.shelf.map((a) => <ShelfItem key={a.artifact.path} item={a} run={view.run!} source={source} />)}
                </ul>
              </section>

              <section aria-label="Interactions" data-elanous-copilot-timeline>
                <h2 className="mb-2 text-sm font-medium">Interactions</h2>
                {view.timeline.length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
                <ul className="max-h-96 space-y-1.5 overflow-y-auto pr-1">
                  {view.notes.length > 0 && view.notes.slice(0, 1).map((n) => (
                    <li key={`note-${n.seq}`} className="rounded border border-border px-2 py-1 text-xs" data-elanous-copilot-note={n.kind}
                      style={{ borderColor: n.ok ? 'var(--status-ok)' : 'var(--status-need)' }}>{n.kind === 'verify' ? 'Checked: ' : 'Why it failed: '}{n.text}</li>
                  ))}
                  {timeline.map((t) => <TimelineRow key={t.seq} row={t} />)}
                </ul>
                {hiddenTalk > 0 && (
                  <button type="button" onClick={() => setAllTalk((v) => !v)} className="mt-1 text-xs text-muted-foreground underline" data-elanous-copilot-talk-toggle>
                    {allTalk ? 'Show messages only' : `Show ${hiddenTalk} tool and progress ${hiddenTalk === 1 ? 'line' : 'lines'}`}
                  </button>
                )}
              </section>
            </div>
          </div>
        </>
      )}

      {view.finished && (
        <p role="status" data-elanous-copilot-done={view.finished.verdict} className="rounded-lg border p-3 text-sm"
          style={{ borderColor: view.finished.verdict === 'done' ? 'var(--status-ok)' : 'var(--status-need)' }}>
          {view.finished.verdict === 'done' ? 'Done — every check passes. ' : view.finished.verdict === 'needs-you' ? 'Waiting for you — ' : 'Stopped — '}
          {view.finished.reason} <span className="text-muted-foreground">({view.finished.rounds} {view.finished.rounds === 1 ? 'round' : 'rounds'} · {view.finished.turns} turns · {view.finished.humanAsks} {view.finished.humanAsks === 1 ? 'question' : 'questions'} to you)</span>
        </p>
      )}
      {service === 'up' && !view.goal && !runError && <p className="text-sm text-muted-foreground">No goal yet. Type one above to start.</p>}
    </main>
  );
}

function NeedsYou({ asks, source, onSent, onError }: { asks: readonly CopilotAsk[]; source: CopilotSource; onSent: () => void; onError: (m: string) => void }) {
  return (
    <section aria-label="Needs you" data-elanous-copilot-needs className="rounded-lg border p-3" style={{ borderColor: 'var(--status-need)' }}>
      <h2 className="mb-2 text-sm font-medium">Needs you</h2>
      {asks.map((a) => <AskCard key={a.card ?? a.seq} ask={a} source={source} onSent={onSent} onError={onError} />)}
    </section>
  );
}

function AskCard({ ask, source, onSent, onError }: { ask: CopilotAsk; source: CopilotSource; onSent: () => void; onError: (m: string) => void }) {
  const [answers, setAnswers] = useState<string[]>(() => ask.questions.map(() => ''));
  const [sent, setSent] = useState(false);
  const send = async () => {
    if (!ask.card) return;
    const got = await source.answer(ask.card, answerNote(answers));
    if (got.kind === 'ok') { setSent(true); onSent(); } else onError(`Your answer was not sent (${got.kind === 'error' ? got.message : 'unavailable'}).`);
  };
  const later = async () => {
    if (!ask.card) return;
    const got = await source.notNow(ask.card);
    if (got.kind === 'ok') { setSent(true); onSent(); } else onError(`Could not set it aside (${got.kind === 'error' ? got.message : 'unavailable'}).`);
  };
  return (
    <div className="space-y-2 text-sm" data-elanous-copilot-ask={ask.card ?? 'none'}>
      <p className="text-muted-foreground">{ask.why}</p>
      {ask.questions.map((q, i) => (
        <label key={q} className="block">
          <span className="mb-1 block">{q}</span>
          <input value={answers[i] ?? ''} disabled={sent || !ask.card} onChange={(e) => setAnswers((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
            className="w-full rounded border border-border bg-background px-2 py-1" />
        </label>
      ))}
      {ask.card && !sent && (
        <div className="flex gap-2">
          <button type="button" disabled={answers.some((x) => !x.trim())} onClick={() => void send()} className="rounded bg-primary px-3 py-1 text-primary-foreground disabled:opacity-50">Send answers</button>
          <button type="button" onClick={() => void later()} className="rounded border border-border px-3 py-1 hover:bg-muted">Not now</button>
        </div>
      )}
      {sent && <p className="text-xs text-muted-foreground">Sent. Copilot picks it up within a few seconds.</p>}
    </div>
  );
}

function MemberCard({ member }: { member: CopilotMember }) {
  return (
    <li className="rounded-lg border border-border p-2 text-sm" data-elanous-copilot-member={member.body} data-state={member.state}>
      <div className="flex items-center gap-2">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_TOKEN[member.state] }} />
        <span className="min-w-0 flex-1 truncate font-medium">{memberLabel(member)}</span>
        <span className="text-xs text-muted-foreground">{member.state === 'needs-you' ? 'needs you' : member.state}</span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Parts {member.parts.join(', ')}</p>
      {member.lastLine && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{member.lastLine}</p>}
    </li>
  );
}

const QUIET_KINDS: ReadonlySet<CopilotTimelineRow['kind']> = new Set(['tool', 'progress']);
const KIND_WORD: Record<CopilotTimelineRow['kind'], string> = { brief: 'brief', handoff: 'handoff', steer: 'steer', progress: 'progress', tool: 'tool', reply: 'reply' };

function TimelineRow({ row }: { row: CopilotTimelineRow }) {
  const body = BODY_LABEL[row.body];
  const [from, to] = row.direction === 'to' ? ['Copilot', body] : [body, 'Copilot'];
  return (
    <li className="text-sm" data-elanous-copilot-interaction={row.kind}>
      <span className="font-medium">{from}</span>
      <span className="text-muted-foreground"> → </span>
      <span className="font-medium">{to}</span>
      <span className="ml-1 rounded bg-muted px-1 text-[10px] uppercase text-muted-foreground">{KIND_WORD[row.kind]} · {row.part}</span>
      <span className="block whitespace-pre-wrap break-words text-xs text-muted-foreground">{row.text.length > 400 ? `${row.text.slice(0, 400)}…` : row.text}</span>
    </li>
  );
}

function ShelfItem({ item, run, source }: { item: CopilotShelfItem; run: string; source: CopilotSource }) {
  const [shown, setShown] = useState<{ text: string } | { url: string } | null>(null);
  const a = item.artifact;
  useEffect(() => {
    let gone = false;
    if (!a.preview) return undefined;
    void source.preview(run, item.seq, a.mime).then((got) => { if (!gone && got.kind === 'ok') setShown(got.value); });
    return () => { gone = true; };
  }, [source, run, item.seq, a.preview, a.mime]);
  return (
    <li className="overflow-hidden rounded-lg border border-border" data-elanous-copilot-artifact={a.path}>
      {shown && 'url' in shown ? (
        <img src={shown.url} alt={a.path} className="max-h-48 w-full object-contain" />
      ) : (
        <pre className="max-h-48 overflow-hidden whitespace-pre-wrap bg-muted/30 p-2 font-mono text-[11px] text-muted-foreground">{shown && 'text' in shown ? shown.text.split('\n').slice(0, 24).join('\n') : a.preview ? 'Loading preview…' : 'No preview for this file.'}</pre>
      )}
      <div className="flex items-baseline gap-2 px-2 py-1.5 text-xs">
        <span className="min-w-0 flex-1 truncate font-mono font-medium">{a.path}</span>
        <span className="text-muted-foreground">{BODY_LABEL[item.body]} · {item.part} · {a.bytes < 1024 ? `${a.bytes} B` : `${Math.round(a.bytes / 1024)} KB`}</span>
      </div>
    </li>
  );
}
