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
import { PageFrame } from '@/components/shell/PageFrame';
import { ProblemLine } from '@/components/shell/ProblemLine';
import { useWords } from '@/lib/screen-words';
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
  stepLabel,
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
  const t = useWords();
  if (!usage || (!usage.error && usage.unreadable === 0 && usage.runs.length === 0)) return null;
  return <section aria-label="Graph node kinds"><details className="text-xs text-muted-foreground">
    <summary>{t('Graph node kinds')}</summary>
    {usage.error && <p>{t('Graph run source unavailable.')}</p>}
    {usage.unreadable > 0 && <p>{t('Some graph runs could not be read.')}</p>}
    <ul className="mt-1 space-y-1">{usage.runs.map(({ graphId, runId, kindUsage, kindDistribution }) => <li key={`${graphId}/${runId}`}>
      {graphId} / {runId}: {kindDistribution ? Object.entries(kindDistribution.counts).map(([kind, count]) => `${kind} ${count}`).join(' · ') : t('kind distribution unavailable')} · {t('total {n}', { n: kindUsage.total })}
      {kindDistribution && Object.keys(kindDistribution.other).length > 0 && ` · ${t('other: {kinds}', { kinds: Object.entries(kindDistribution.other).map(([kind, count]) => `${kind} ${count}`).join(', ') })}`}
      {kindUsage.hiddenDecision.detected && ` · ${t('conditional branch without decision node ({branches})', { branches: kindUsage.hiddenDecision.branches.map(branch => `${branch.from} → ${branch.to}`).join(', ') })}`}
    </li>)}</ul>
  </details></section>;
}

export function DesktopHome() {
  const { client, config, daemonAvailable, setSessionId } = useDaemon();
  const t = useWords();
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
  const health = useMemo(() => healthStrip(doctorState === 'healthy' ? body : null, usage, HOME.lowSubscriptionPercent, reach, t), [body, usage, doctorState, reach, t]);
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
  // A heading stands only over something: with nothing to decide and nothing at work, the line under the greeting says it.
  const partlyRead = !!body && (!body.working.workers.ok || !body.working.elans.ok);
  const needsShown = doctorState === 'checking' || doctorState === 'needs-you' || (!!body && !body.needsYou.ok) || cards.length > 0 || decideError !== null;
  const workingShown = partlyRead || working.length > 0;
  const noticedShown = !!body && (!body.noticed.ok || body.noticed.items.length > 0 || noticedError !== null);
  return (
    <div data-elanous-desktop-home>
    <PageFrame title={t(greeting(new Date(now).getHours()))}
      lead={<span data-elanous-home-summary>{body ? summaryLine(body, healthWarnings(health), t) : loadError ? t('Elanous is not answering right now.') : '\u00a0'}</span>}>
      <section aria-label={t('Composer')} className="rounded-lg border border-border bg-card p-3">
        <div className="flex items-end gap-2">
          <textarea aria-label={t('Ask, build, or run anything')} value={text} rows={2} onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey || event.altKey ||
                  event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              if (!event.repeat) send();
            }}
            placeholder={t('Ask, build, or run anything…')} className="min-h-12 flex-1 resize-none bg-transparent text-sm outline-none focus-visible:outline-none" />
          <button type="button" aria-label={t('Send')} disabled={!text.trim() || (picked != null && !projects.some((project) => project.id === picked))} onClick={send}
            className="inline-flex size-8 items-center justify-center rounded-md bg-primary text-primary-foreground"><ArrowUp className="size-4" /></button>
        </div>
        <div data-elanous-home-route className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{t('Goes to')}</span>
          <select aria-label={t('Destination')} value={picked === undefined ? (hint.projectId ?? '') : (picked ?? '')}
            onChange={(event) => {
              minValidLoadSeq.current = loadSeq.current;
              setPicked(event.target.value === '' ? null : event.target.value);
            }}
            className="h-6 rounded-md border border-input bg-card px-1 text-xs text-foreground">
            <option value="">{t('Chat')}</option>
            {picked != null && !projects.some((project) => project.id === picked) && <option value={picked} disabled>{t('Unavailable project')}</option>}
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <span>{t(hint.reason)}</span>
          <span className="ml-auto">{t('Enter to send')}</span>
        </div>
        {sendError && <p role="alert" className="mt-2 text-xs text-destructive">{t('Could not open Chat. Try sending again.')}</p>}
      </section>

      {needsShown && <section aria-label={t('Needs you')} data-elanous-home-needs className="space-y-2">
        <h2 className="text-sm font-semibold">{t('Needs you')}</h2>
        {doctorState === 'checking' && <p role="status" className="text-sm text-muted-foreground">{t('Checking the Elanous background service…')}</p>}
        {doctorState === 'needs-you' && (
          <div data-elanous-doctor-card role="alert" className="rounded-lg border border-border bg-card p-4">
            <p className="text-sm font-medium">{t('Elanous could not restore its connection')}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t('Restart Elanous or check the background service, then reopen Home.')}</p>
          </div>
        )}
        {body && !body.needsYou.ok && <p className="text-sm text-muted-foreground">{t('Decisions could not load.')}</p>}
        {body?.needsYou.ok && cards.length > 0 && (
          <ul className="space-y-2">
            {cards.slice(0, HOME.needsYouMax).map((item) => (
              <li key={item.id} id={`decision-${item.id}`} data-elanous-home-card className="rounded-lg border border-border bg-card p-4">
                <div className="flex items-start gap-2">
                  <StatusDot status="need" className="mt-2" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{item.title}</p>
                    {item.why && <p className="mt-1 text-xs text-muted-foreground">{item.why}</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {item.options.map((option) => (
                        <button key={option.id} type="button" disabled={busy !== null} onClick={() => void choose(item.id, option.id)}
                          className={`min-h-8 rounded-md border bg-card px-3 text-[13px] font-medium hover:bg-muted ${option.id === item.recommended ? 'border-primary' : 'border-input'}`}>
                          {option.label}{option.id === item.recommended ? ` · ${t('suggested')}` : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </li>
            ))}
            {cards.length > HOME.needsYouMax && <li className="text-xs text-muted-foreground">{t('+{n} more', { n: cards.length - HOME.needsYouMax })}</li>}
          </ul>
        )}
        {decideError && <ProblemLine said="Your choice was not saved. Try again." raw={decideError} />}
      </section>}

      {workingShown && body && <section aria-label={t('Working now')} data-elanous-home-working className="space-y-2">
        <h2 className="text-sm font-semibold">{t('Working now')}</h2>
        {!body.working.workers.ok && !body.working.elans.ok && working.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('Workers and Elans could not load.')}</p>
        ) : working.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('Some activity could not be loaded.')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {working.slice(0, HOME.workingMax).map((item) => (
              <li key={`${item.kind}:${item.id}`} className="flex min-h-10 items-center gap-2 px-4 py-1 text-sm">
                <StatusDot status={item.step === 'stopped' ? 'idle' : item.needsYou ? 'need' : 'running'} />
                {workSession(item, sessions) ? (
                  <button type="button" className="min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline focus-visible:underline" onClick={() => {
                    const id = workSession(item, sessions);
                    if (!id) return;
                    setSessionId(id);
                    window.location.assign('/app/chat/');
                  }}>{item.title}</button>
                ) : <span className="min-w-0 flex-1 truncate">{item.title}</span>}
                <span className="shrink-0 text-xs text-muted-foreground">{item.step === 'stopped' ? t(capsuleText.capsuleStopped) : stepLabel(item.step, t)}</span>
                {item.kind === 'worker' && <CapsuleStop id={item.id} client={client} onStopped={() => setBody(current => current ? {
                  ...current, working: { ...current.working, workers: { ...current.working.workers,
                    items: current.working.workers.items.map(row => row.id === item.id ? { ...row, step: 'stopped', needsYou: false } : row),
                  } },
                } : current)} />}
                <span className="shrink-0 rounded-full bg-muted px-2 text-[11px] text-muted-foreground">{t(item.body)}</span>
                <span className="min-w-10 shrink-0 text-right text-xs text-muted-foreground">{sinceLabel(item.since, now, t)}</span>
                {item.watch && (
                  <a href={`/app${item.watch}`} data-elanous-home-watch={item.id} className="shrink-0 text-xs font-medium text-link hover:underline">{t('Watch')}</a>
                )}
              </li>
            ))}
            {working.length > HOME.workingMax && <li className="px-4 py-2 text-xs text-muted-foreground">{t('+{n} more', { n: working.length - HOME.workingMax })}</li>}
          </ul>
        )}
      </section>}

      {body && (noticedShown ? <NoticedPanel items={body.noticed.items} source={body.noticed.source} ok={body.noticed.ok} busy={busy} error={noticedError}
        used={noticedUsed} onUse={(id) => void actNoticed(id, 'use')} onIgnore={(id) => void actNoticed(id, 'ignore')} />
        : (needsShown || workingShown) && <section aria-label={t('Noticed across your projects')} data-elanous-home-noticed className="text-xs text-muted-foreground">
          {t(body.noticed.source === null ? 'Nothing yet — this Elanous does not look across projects.' : 'Nothing noticed yet.')}</section>)}

      <GraphKindUsagePanel usage={body?.graphKindUsage} />

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
        <footer aria-label="Health" data-elanous-home-health className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {health.map((item) => (
            <span key={item.id} className="flex items-center gap-1.5"><StatusDot status={item.status} />{item.label}</span>
          ))}
        </footer>
        <OfficeDesktopEntry source={officeSource} />
      </div>
    </PageFrame>
    </div>
  );
}
