'use client';

// DESKTOP-HOME-FIRST-SCREEN (0.4.5 P0 · 대표 12-03 22:49 «첫 화면부터 들어가고 싶지 않다») — the desktop's first screen
// (내부 문서 `DESKTOP-EXPERIENCE` §4): greeting + one summary line · one composer that says where it goes ·
// Needs you (closed-choice decisions only) · Working now (workers ⊕ Elans) · Noticed across your projects · health strip.
// Data = GET /v1/desktop/home (one read) ⊕ /v1/usage ⊕ /v1/projects ⊕ the session store. Numbers = the menu-tree policy.
// Colours = theme tokens only (STATUS_COLOR → --status-*). Read once on arrival and on focus — no polling loop.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DesktopHealthDoctor, requestDesktopDoctor, type DoctorState } from '@/lib/desktop-health-doctor';
import { OfficeDesktopEntry } from '../views/OfficeDesktopEntry';
import { officeDataSource } from '../../lib/office-data';
import { ArrowUp } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import { decide } from '@/lib/decisions-api';
import { stageHomeChatSubmit } from '@/lib/home-chat-submit';
import { DESKTOP_MENU_TREE } from '@/lib/desktop-menu-tree';
import { CapsuleStop } from './CapsuleStop';
import { messagesEn as capsuleText } from '../../../../../src/expression/i18n/messages.en';
import { StatusDot } from './StatusDot';
import { NoticedPanel } from './NoticedPanel';
import {
  actOnNoticed,
  failedSources,
  greeting,
  homePath,
  healthStrip,
  healthWarnings,
  routeHint,
  sinceLabel,
  summaryLine,
  workingNow,
  workSession,
  type HomeBody,
  type RouteProject,
  type RouteSession,
  type UsageRow,
} from '@/lib/desktop-home';

const HOME = DESKTOP_MENU_TREE.home;
type HomeWithGraphUsage = HomeBody & { graphKindUsage?: { unreadable: number; error?: string; runs: { graphId: string; runId: string; kindDistribution?: { counts: Record<string, number>; other: Record<string, number> } | null; kindUsage: { total: number; hiddenDecision: { detected: boolean; branches: { from: string; to: string }[] } } }[] } };

export function GraphKindUsagePanel({ usage }: { usage?: HomeWithGraphUsage['graphKindUsage'] }) {
  if (!usage) return null;
  return <section aria-label="Graph node kinds">
    <h2>Graph node kinds</h2>
    {usage.error && <p>Graph run source unavailable.</p>}
    {usage.unreadable > 0 && <p>Some graph runs could not be read.</p>}
    <ul>{usage.runs.map(({ graphId, runId, kindUsage, kindDistribution }) => <li key={`${graphId}/${runId}`}>
      {graphId} / {runId}: {kindDistribution ? Object.entries(kindDistribution.counts).map(([kind, count]) => `${kind} ${count}`).join(' · ') : 'kind distribution unavailable'} · total {kindUsage.total}
      {kindDistribution && Object.keys(kindDistribution.other).length > 0 && ` · other: ${Object.entries(kindDistribution.other).map(([kind, count]) => `${kind} ${count}`).join(', ')}`}
      {kindUsage.hiddenDecision.detected && ` · conditional branch without decision node (${kindUsage.hiddenDecision.branches.map(branch => `${branch.from} → ${branch.to}`).join(', ')})`}
    </li>)}</ul>
  </section>;
}

export function DesktopHome() {
  const { client, config, daemonAvailable, setSessionId } = useDaemon();
  const officeSource = useMemo(() => officeDataSource(client), [client]);
  const [doctorState, setDoctorState] = useState<DoctorState>('healthy');
  const wasAvailable = useRef(false);
  const doctor = useMemo(() => new DesktopHealthDoctor(requestDesktopDoctor, setDoctorState), []);
  const [body, setBody] = useState<HomeWithGraphUsage | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [usage, setUsage] = useState<UsageRow[] | null>(null);
  const [projects, setProjects] = useState<RouteProject[]>([]);
  const [sessions, setSessions] = useState<RouteSession[]>([]);
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState(false);
  const leavingForChat = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [decideError, setDecideError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [noticedError, setNoticedError] = useState<string | null>(null);
  const [noticedUsed, setNoticedUsed] = useState<ReadonlySet<string>>(new Set());

  // The project Home is aimed at (picked, else the latest conversation's): Noticed shows suggestions for it only.
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const activeRef = useRef<{ id: string; atMs: number } | null>(null);
  const loadSeq = useRef(0);
  const appliedLoadSeq = useRef(0);
  const minValidLoadSeq = useRef(0);
  const latestOpenRef = useRef<string | null | undefined>(undefined);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setNow(Date.now());
    const [use, proj, store, act] = await Promise.allSettled([
      client.fetchJson<{ ok?: boolean; rows?: UsageRow[] }>('/v1/usage'),
      client.fetchJson<{ projects?: RouteProject[] }>('/v1/projects'),
      client.fetchJson<{ sessions?: { id: string; projectId?: string; updatedAt: string }[] }>('/v1/sessions/store'),
      client.fetchJson<{ projectId: string | null; at: string | null }>('/v1/desktop/active-project'),
    ]);
    if (seq <= minValidLoadSeq.current) return;
    const active = act.status === 'fulfilled' && act.value.projectId && act.value.at && Number.isFinite(Date.parse(act.value.at)) ? { id: act.value.projectId, atMs: Date.parse(act.value.at) } : null;
    const projectList = proj.status === 'fulfilled' && Array.isArray(proj.value.projects) ? proj.value.projects : [];
    const sessionList = store.status === 'fulfilled' ? (store.value.sessions ?? []).map((s) => ({ id: s.id, ...(s.projectId ? { projectId: s.projectId } : {}), updatedAt: s.updatedAt })) : [];
    const open = routeHint(projectList, sessionList, pickedRef.current, Date.now(), HOME.routeRecentMs, active).projectId;
    latestOpenRef.current = open;
    const home = await client.fetchJson<HomeWithGraphUsage>(homePath(open)).then((value) => ({ ok: true as const, value }), (reason: unknown) => ({ ok: false as const, reason }));
    if (seq <= minValidLoadSeq.current || seq < appliedLoadSeq.current) return; // invalidated by destination change or a newer completed read
    if (latestOpenRef.current !== undefined && open !== latestOpenRef.current) return; // superseded by a newer read for a different destination
    appliedLoadSeq.current = seq;
    activeRef.current = active;
    if (home.ok) { setBody(home.value); setLoadError(null); } else { setBody(null); setLoadError(String(home.reason)); }
    setUsage(use.status === 'fulfilled' && use.value.ok !== false ? use.value.rows ?? [] : null);
    if (proj.status === 'fulfilled') setProjects(projectList);
    setSessions(sessionList);
  }, [client]);

  useEffect(() => {
    void load();
    // The daemon scans the other projects' sessions after answering (it can take a moment): look once more.
    const later = window.setTimeout(() => { void load(); }, 4000);
    const onFocus = () => { void load(); };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) leavingForChat.current = false;
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.clearTimeout(later);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [load]);

  useEffect(() => { if (picked !== undefined) void load(); }, [picked, load]);

  useEffect(() => {
    if (!config.baseUrl || daemonAvailable === undefined) return;
    if (daemonAvailable) {
      wasAvailable.current = true;
      doctor.healthy();
    } else if (wasAvailable.current || loadError !== null) {
      void doctor.unreachable();
    }
  }, [config.baseUrl, daemonAvailable, doctor, loadError]);

  useEffect(() => { if (doctorState === 'recovered') void load(); }, [doctorState, load]);

  const reach = doctorState === 'needs-you' || loadError !== null
    ? 'refused' as const
    : body ? 'answered' as const : 'loading' as const;
  const health = useMemo(() => healthStrip(doctorState === 'healthy' ? body : null, usage, HOME.lowSubscriptionPercent, reach), [body, usage, doctorState, loadError, reach]);
  const working = body ? workingNow(body) : [];
  const hint = routeHint(projects, sessions, picked, now, HOME.routeRecentMs, activeRef.current);

  // Observation: one line per drawn Home (elanous logs --surface pwa --category desktop.home).
  useEffect(() => {
    if (!body) return;
    debugLog('desktop.home', {
      needs: body.needsYou.total, working: working.length, noticed: body.noticed.total,
      health: healthWarnings(health) === 0 ? 'ok' : 'warn', failed: failedSources(body),
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per answer
  }, [body]);

  const send = () => {
    const message = text.trim();
    if (!message || leavingForChat.current || (picked != null && !projects.some((project) => project.id === picked))) return;
    setSendError(false);
    leavingForChat.current = true;
    try {
      window.location.assign(stageHomeChatSubmit(message, hint.projectId));
      debugLog('desktop.home.send', { project: hint.projectId, reason: hint.reason });
    } catch {
      leavingForChat.current = false;
      setSendError(true);
      debugLog('desktop.home.send.failed', { project: hint.projectId });
    }
  };

  const choose = async (id: string, option: string) => {
    setBusy(`${id}:${option}`);
    setDecideError(null);
    try {
      await decide(client, id, option);
      await load();
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (why !== 'decision cancelled') setDecideError(why);
    } finally { setBusy(null); }
  };

  const actNoticed = async (id: string, action: 'use' | 'ignore') => {
    setBusy(`noticed:${id}`);
    setNoticedError(null);
    try {
      await actOnNoticed((path, init) => client.fetchResponse(path, init), id, action, hint.projectId);
      debugLog('desktop.home.noticed', { id, action });
      if (action === 'use') setNoticedUsed((prev) => new Set(prev).add(id));
      else await load();
    } catch (error) {
      setNoticedError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(null); }
  };

  const cards = body?.needsYou.items ?? [];
  useEffect(() => {
    const focusDecision = () => {
      const id = window.location.hash.slice(1);
      if (!id.startsWith('decision-')) return;
      document.getElementById(decodeURIComponent(id))?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    };
    focusDecision();
    window.addEventListener('hashchange', focusDecision);
    return () => window.removeEventListener('hashchange', focusDecision);
  }, [body]);
  return (
    <div data-elanous-desktop-home className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
      <header>
        <h1 className="text-[26px] font-semibold tracking-tight">{greeting(new Date(now).getHours())}</h1>
        <p data-elanous-home-summary className="mt-1 text-sm text-muted-foreground">
          {body ? summaryLine(body, healthWarnings(health)) : loadError ? 'Elanous is not answering right now.' : 'Looking at what is going on…'}
        </p>
      </header>

      <OfficeDesktopEntry source={officeSource} />
      <section aria-label="Composer" className="rounded-[14px] border border-border bg-card p-3">
        <div className="flex items-end gap-2">
          <textarea aria-label="Ask, build, or run anything" value={text} rows={2} onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey || event.altKey ||
                  event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              if (!event.repeat) send();
            }}
            placeholder="Ask, build, or run anything…" className="min-h-[3rem] flex-1 resize-none bg-transparent text-[15px] outline-none placeholder:text-muted-foreground" />
          <button type="button" aria-label="Send" disabled={!text.trim() || (picked != null && !projects.some((project) => project.id === picked))} onClick={send}
            className="rounded-lg bg-primary p-2 text-primary-foreground disabled:opacity-40"><ArrowUp className="h-4 w-4" /></button>
        </div>
        <div data-elanous-home-route className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>Goes to</span>
          <select aria-label="Destination" value={picked === undefined ? (hint.projectId ?? '') : (picked ?? '')}
            onChange={(event) => {
              minValidLoadSeq.current = loadSeq.current;
              setPicked(event.target.value === '' ? null : event.target.value);
            }}
            className="rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground">
            <option value="">Chat</option>
            {picked != null && !projects.some((project) => project.id === picked) && <option value={picked} disabled>Unavailable project</option>}
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <span>— {hint.reason}</span>
          <span className="ml-auto">Enter to send</span>
        </div>
        {sendError && <p role="alert" className="mt-2 text-xs text-destructive">Could not open Chat. Try sending again.</p>}
      </section>

      <section aria-label="Needs you" data-elanous-home-needs>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Needs you</h2>
        {doctorState === 'checking' && <p role="status" className="mb-2 text-sm text-muted-foreground">Checking the Elanous background service…</p>}
        {doctorState === 'needs-you' && (
          <div data-elanous-doctor-card role="alert" className="mb-2 rounded-[10px] border border-border bg-card p-3">
            <p className="text-sm font-medium">Elanous could not restore its connection</p>
            <p className="mt-1 text-xs text-muted-foreground">Restart Elanous or check the background service, then reopen Home.</p>
          </div>
        )}
        {!body ? null : !body.needsYou.ok ? (
          <p className="text-sm text-muted-foreground">Decisions could not load.</p>
        ) : cards.length === 0 ? (
          doctorState === 'needs-you' ? null : <p className="text-sm text-muted-foreground">Nothing needs you.</p>
        ) : (
          <ul className="space-y-2">
            {cards.slice(0, HOME.needsYouMax).map((item) => (
              <li key={item.id} id={`decision-${item.id}`} data-elanous-home-card className="rounded-[10px] border border-border bg-card p-3">
                <div className="flex items-start gap-2">
                  <span className="mt-1.5"><StatusDot status="need" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{item.title}</p>
                    {item.why && <p className="mt-0.5 text-xs text-muted-foreground">{item.why}</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {item.options.map((option) => (
                        <button key={option.id} type="button" disabled={busy !== null} onClick={() => void choose(item.id, option.id)}
                          className={`rounded-md border px-2.5 py-1 text-xs ${option.id === item.recommended ? 'border-primary text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}>
                          {option.label}{option.id === item.recommended ? ' · suggested' : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </li>
            ))}
            {cards.length > HOME.needsYouMax && <li className="text-xs text-muted-foreground">+{cards.length - HOME.needsYouMax} more</li>}
          </ul>
        )}
        {decideError && <p role="alert" className="mt-2 text-xs text-destructive">{decideError}</p>}
      </section>

      <section aria-label="Working now" data-elanous-home-working>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Working now</h2>
        {!body ? null : !body.working.workers.ok && !body.working.elans.ok ? (
          <p className="text-sm text-muted-foreground">Workers and Elans could not load.</p>
        ) : working.length === 0 ? (
          <p className="text-sm text-muted-foreground">{!body.working.workers.ok || !body.working.elans.ok ? 'Some activity could not be loaded.' : 'No tasks yet.'}</p>
        ) : (
          <ul className="divide-y divide-border rounded-[10px] border border-border bg-card">
            {working.slice(0, HOME.workingMax).map((item) => (
              <li key={`${item.kind}:${item.id}`} className="flex items-center gap-2 px-3 py-2 text-[13.5px]">
                <StatusDot status={item.step === 'stopped' ? 'idle' : item.needsYou ? 'need' : 'running'} />
                {workSession(item, sessions) ? (
                  <button type="button" className="min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline focus-visible:underline" onClick={() => {
                    const id = workSession(item, sessions);
                    if (!id) return;
                    setSessionId(id);
                    window.location.assign('/app/chat/');
                  }}>{item.title}</button>
                ) : <span className="min-w-0 flex-1 truncate">{item.title}</span>}
                <span className="shrink-0 text-xs text-muted-foreground">{item.step === 'stopped' ? capsuleText.capsuleStopped : item.step}</span>
                {item.kind === 'worker' && <CapsuleStop id={item.id} client={client} onStopped={() => setBody(current => current ? {
                  ...current, working: { ...current.working, workers: { ...current.working.workers,
                    items: current.working.workers.items.map(row => row.id === item.id ? { ...row, step: 'stopped', needsYou: false } : row),
                  } },
                } : current)} />}
                <span className="shrink-0 rounded border border-border px-1.5 text-[11px] text-muted-foreground">{item.body}</span>
                <span className="w-10 shrink-0 text-right text-xs text-muted-foreground">{sinceLabel(item.since, now)}</span>
                {item.watch && (
                  <a href={`/app${item.watch}`} data-elanous-home-watch={item.id} className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs font-medium hover:bg-muted">Watch</a>
                )}
              </li>
            ))}
            {working.length > HOME.workingMax && <li className="px-3 py-2 text-xs text-muted-foreground">+{working.length - HOME.workingMax} more</li>}
          </ul>
        )}
      </section>

      <GraphKindUsagePanel usage={body?.graphKindUsage} />

      {body && <NoticedPanel items={body.noticed.items} source={body.noticed.source} ok={body.noticed.ok} busy={busy} error={noticedError}
        used={noticedUsed} onUse={(id) => void actNoticed(id, 'use')} onIgnore={(id) => void actNoticed(id, 'ignore')} />}

      <footer aria-label="Health" data-elanous-home-health className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
        {health.map((item) => (
          <span key={item.id} className="flex items-center gap-1.5"><StatusDot status={item.status} />{item.label}</span>
        ))}
      </footer>
    </div>
  );
}
