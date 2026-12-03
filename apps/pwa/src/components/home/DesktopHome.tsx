'use client';

// DESKTOP-HOME-FIRST-SCREEN (0.4.5 P0 · 대표 12-03 22:49 «첫 화면부터 들어가고 싶지 않다») — the desktop's first screen
// (내부 문서 `DESKTOP-EXPERIENCE` §4): greeting + one summary line · one composer that says where it goes ·
// Needs you (closed-choice decisions only) · Working now (workers ⊕ Elans) · Noticed across your projects · health strip.
// Data = GET /v1/desktop/home (one read) ⊕ /v1/usage ⊕ /v1/projects ⊕ the session store. Numbers = the menu-tree policy.
// Colours = theme tokens only (STATUS_COLOR → --status-*). Read once on arrival and on focus — no polling loop.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import { decide } from '@/lib/decisions-api';
import { writeSharePrefill } from '@/lib/share-prefill';
import { DESKTOP_MENU_TREE } from '@/lib/desktop-menu-tree';
import { StatusDot } from './StatusDot';
import {
  failedSources,
  greeting,
  healthStrip,
  healthWarnings,
  routeHint,
  sinceLabel,
  summaryLine,
  workingNow,
  type HomeBody,
  type RouteProject,
  type RouteSession,
  type UsageRow,
} from '@/lib/desktop-home';

const HOME = DESKTOP_MENU_TREE.home;

export function DesktopHome() {
  const { client } = useDaemon();
  const [body, setBody] = useState<HomeBody | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [usage, setUsage] = useState<UsageRow[] | null>(null);
  const [projects, setProjects] = useState<RouteProject[]>([]);
  const [sessions, setSessions] = useState<RouteSession[]>([]);
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [decideError, setDecideError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    setNow(Date.now());
    const [home, use, proj, store] = await Promise.allSettled([
      client.fetchJson<HomeBody>('/v1/desktop/home'),
      client.fetchJson<{ ok?: boolean; rows?: UsageRow[] }>('/v1/usage'),
      client.fetchJson<{ projects?: RouteProject[] }>('/v1/projects'),
      client.fetchJson<{ sessions?: { projectId?: string; updatedAt: string }[] }>('/v1/sessions/store'),
    ]);
    if (home.status === 'fulfilled') { setBody(home.value); setLoadError(null); } else { setBody(null); setLoadError(String(home.reason)); }
    setUsage(use.status === 'fulfilled' && use.value.ok !== false ? use.value.rows ?? [] : null);
    if (proj.status === 'fulfilled') setProjects(Array.isArray(proj.value.projects) ? proj.value.projects : []);
    if (store.status === 'fulfilled') setSessions((store.value.sessions ?? []).map((s) => ({ ...(s.projectId ? { projectId: s.projectId } : {}), updatedAt: s.updatedAt })));
  }, [client]);

  useEffect(() => {
    void load();
    const onFocus = () => { void load(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  const health = useMemo(() => healthStrip(body, usage, HOME.lowSubscriptionPercent), [body, usage]);
  const working = body ? workingNow(body) : [];
  const hint = routeHint(projects, sessions, picked, now, HOME.routeRecentMs);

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
    if (!message) return;
    writeSharePrefill(message);
    debugLog('desktop.home.send', { project: hint.projectId, reason: hint.reason });
    window.location.assign(hint.projectId ? `/app/chat/?project=${encodeURIComponent(hint.projectId)}` : '/app/chat/');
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

  const cards = body?.needsYou.items ?? [];
  return (
    <div data-elanous-desktop-home className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">
      <header>
        <h1 className="text-[26px] font-semibold tracking-tight">{greeting(new Date(now).getHours())}</h1>
        <p data-elanous-home-summary className="mt-1 text-sm text-muted-foreground">
          {body ? summaryLine(body, healthWarnings(health)) : loadError ? 'Elanous is not answering right now.' : 'Looking at what is going on…'}
        </p>
      </header>

      <section aria-label="Composer" className="rounded-[14px] border border-border bg-card p-3">
        <div className="flex items-end gap-2">
          <textarea aria-label="Ask, build, or run anything" value={text} rows={2} onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }}
            placeholder="Ask, build, or run anything…" className="min-h-[3rem] flex-1 resize-none bg-transparent text-[15px] outline-none placeholder:text-muted-foreground" />
          <button type="button" aria-label="Send" disabled={!text.trim()} onClick={send}
            className="rounded-lg bg-primary p-2 text-primary-foreground disabled:opacity-40"><ArrowUp className="h-4 w-4" /></button>
        </div>
        <div data-elanous-home-route className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>Goes to</span>
          <select aria-label="Destination" value={picked === undefined ? (hint.projectId ?? '') : (picked ?? '')}
            onChange={(event) => setPicked(event.target.value === '' ? null : event.target.value)}
            className="rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground">
            <option value="">Chat</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <span>— {hint.reason}</span>
          <span className="ml-auto">⌘↵</span>
        </div>
      </section>

      <section aria-label="Needs you" data-elanous-home-needs>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Needs you</h2>
        {!body ? null : !body.needsYou.ok ? (
          <p className="text-sm text-muted-foreground">Decisions could not load.</p>
        ) : cards.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing needs you.</p>
        ) : (
          <ul className="space-y-2">
            {cards.slice(0, HOME.needsYouMax).map((item) => (
              <li key={item.id} data-elanous-home-card className="rounded-[10px] border border-border bg-card p-3">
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
          <p className="text-sm text-muted-foreground">No tasks yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-[10px] border border-border bg-card">
            {working.slice(0, HOME.workingMax).map((item) => (
              <li key={`${item.kind}:${item.id}`} className="flex items-center gap-2 px-3 py-2 text-[13.5px]">
                <StatusDot status={item.needsYou ? 'need' : 'running'} />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{item.step}</span>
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

      <section aria-label="Noticed across your projects" data-elanous-home-noticed>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Noticed across your projects</h2>
        <p className="text-sm text-muted-foreground">
          {body && body.noticed.source === null ? 'Nothing yet — suggestions across your projects are coming in a later version.' : 'Nothing noticed yet.'}
        </p>
      </section>

      <footer aria-label="Health" data-elanous-home-health className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
        {health.map((item) => (
          <span key={item.id} className="flex items-center gap-1.5"><StatusDot status={item.status} />{item.label}</span>
        ))}
      </footer>
    </div>
  );
}
