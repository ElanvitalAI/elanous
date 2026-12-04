'use client';

// DESKTOP-OVERVIEW-GRID · DESKTOP-NEEDS-YOU-STRIP · DESKTOP-PICKER-SUPPLY-HINT (0.4.5 · 대표 12-04 08:13 · 10:14 · 10:15 ·
// 내부 문서 `DESKTOP-SHELL-REDESIGN` §4c) — the desktop's first screen: a «Needs you» strip (answer a pane from here),
// every terminal pane and chat grouped by project, then the Elans. Data = GET /v1/desktop/overview ⊕ /v1/projects ⊕ the
// session store ⊕ /v1/usage. Re-read on focus and every page.refresh_ms while visible — never while hidden.
//
// Room left for 0.4.6 (no fake features here): each tile carries data-elanous-slot="handoff" (pane → pane arrows ·
// DESKTOP-PANE-HANDOFF) and "receipt" (done receipt · same-file notice · DESKTOP-PANE-RECEIPTS); the grid carries
// data-elanous-slot="select" for «promote these panes to an Elan organ» (DESKTOP-PROMOTE-TO-ORGAN).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { DESKTOP_MENU_TREE } from '@/lib/desktop-menu-tree';
import { DESKTOP_OVERVIEW } from '@/lib/desktop-overview';
import { STATUS_COLOR } from '@/lib/desktop-home';
import { centerTerminalPolicy, loadCenterTerminalState, saveCenterTerminalState } from '@/lib/center-terminal-split';
import { PickerSupplyHint } from './PickerSupplyHint';
import { OverviewUtilities } from './OverviewUtilities';
import {
  DESKTOP_OVERVIEW_INPUT_PATH,
  DESKTOP_OVERVIEW_PANE_PATH,
  DESKTOP_OVERVIEW_PATH,
  PANE_STATE_DOT,
  PANE_STATE_LABEL,
  needsYouStrip,
  overviewGroups,
  projectForFolder,
  type OverviewChat,
  type OverviewPane,
  type OverviewProject,
} from '../../../../../src/maturity/desktop-overview';
import { pickerSupply, type UsageRowFacts } from '../../../../../src/maturity/desktop-picker-supply';
import { isOperationalSession } from '../../../../../src/maturity/desktop-menu-tree';

interface OverviewBody {
  panes: OverviewPane[];
  elans: { ok: boolean; items: { id: string; title: string; steps: number; lastTickAt: string }[]; error?: string };
}
interface StoreCard { id: string; title: string; projectId?: string; updatedAt: string; preview?: string }

const shortId = (id: string): string => id.replace(/^split-/, '').slice(-6);

function Dot({ state }: { state: OverviewPane['state'] }) {
  return <span aria-hidden className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLOR[PANE_STATE_DOT[state]] }} />;
}

export function DesktopOverview() {
  const { client, setSessionId } = useDaemon();
  const [body, setBody] = useState<OverviewBody | null>(null);
  const [projects, setProjects] = useState<OverviewProject[]>([]);
  const [chats, setChats] = useState<OverviewChat[]>([]);
  const [usage, setUsage] = useState<UsageRowFacts[] | null>(null);
  const [error, setError] = useState('');
  const [chooser, setChooser] = useState<{ projectId: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const [o, p, s] = await Promise.allSettled([
      client.fetchJson<OverviewBody>(DESKTOP_OVERVIEW_PATH),
      client.fetchJson<{ projects?: OverviewProject[] }>('/v1/projects'),
      client.fetchJson<{ sessions?: StoreCard[] }>('/v1/sessions/store'),
    ]);
    if (o.status === 'fulfilled') { setBody(o.value); setError(''); } else setError('The terminal panes could not be loaded.');
    if (p.status === 'fulfilled') setProjects(Array.isArray(p.value.projects) ? p.value.projects : []);
    if (s.status === 'fulfilled') {
      const cards = Array.isArray(s.value.sessions) ? s.value.sessions : [];
      setChats(cards.filter((c) => !isOperationalSession(DESKTOP_MENU_TREE, { id: c.id, title: c.title, ...(c.preview ? { preview: c.preview } : {}) }))
        .map((c) => ({ id: c.id, title: c.title || 'Untitled chat', updatedAt: c.updatedAt, ...(c.projectId ? { projectId: c.projectId } : {}) })));
    }
  }, [client]);

  useEffect(() => {
    void load();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onFocus = () => { void load(); };
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void load(); }, DESKTOP_OVERVIEW.page.refreshMs);
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [load]);

  const openChooser = (projectId: string | null) => {
    setChooser({ projectId });
    void client.fetchJson<{ ok?: boolean; rows?: UsageRowFacts[] }>('/v1/usage')
      .then((u) => setUsage(u.ok === false ? [] : u.rows ?? []))
      .catch(() => setUsage([]));
  };

  const panes = body?.panes ?? [];
  const strip = useMemo(() => needsYouStrip(panes, DESKTOP_OVERVIEW), [panes]);
  const groups = useMemo(() => overviewGroups(panes, chats, projects, DESKTOP_OVERVIEW), [panes, chats, projects]);
  const supply = useMemo(() => pickerSupply(usage, DESKTOP_OVERVIEW), [usage]);
  const running = panes.filter((p) => p.state === 'running').length;

  /** Show a pane in its project's chat page: the center split opens on that shell (the page adopts it by id). */
  const openPane = (pane: OverviewPane) => {
    const project = projectForFolder(pane.cwd, projects);
    try {
      const policy = centerTerminalPolicy();
      const storage = window.localStorage;
      const state = loadCenterTerminalState(storage, policy, project?.id ?? null);
      saveCenterTerminalState(storage, policy, project?.id ?? null, { ...state, open: true, terminalId: pane.terminalId });
    } catch { /* the page still opens; only the split is not pre-opened */ }
    window.location.assign(project ? `/app/chat/?project=${encodeURIComponent(project.id)}` : '/app/chat/');
  };
  const openChat = (chat: OverviewChat) => {
    setSessionId(chat.id);
    window.location.assign(chat.projectId ? `/app/chat/?project=${encodeURIComponent(chat.projectId)}` : '/app/chat/');
  };
  const send = async (pane: OverviewPane, input: { kind: 'reply'; text: string } | { kind: 'approve' } | { kind: 'deny' }) => {
    setNotice('');
    try {
      await client.fetchJson(DESKTOP_OVERVIEW_INPUT_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ terminalId: pane.terminalId, ...input }) });
      if (input.kind === 'reply') setReplies((r) => ({ ...r, [pane.terminalId]: '' }));
      setNotice(`Sent to ${pane.cwd ? pane.cwd.split(/[\\/]/).filter(Boolean).at(-1) : 'the pane'}.`);
      void load();
    } catch {
      setNotice('The pane did not take the input. Open it to answer there.');
    }
  };
  const newPane = async (launcher: string) => {
    if (!chooser) return;
    setBusy(true);
    try {
      await client.fetchJson(DESKTOP_OVERVIEW_PANE_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launcher, ...(chooser.projectId ? { projectId: chooser.projectId } : {}) }) });
      setChooser(null);
      void load();
    } catch {
      setNotice('The pane could not be opened.');
    } finally { setBusy(false); }
  };

  const projectName = (pane: OverviewPane) => projectForFolder(pane.cwd, projects)?.name ?? 'No project';

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4" data-elanous-overview>
      <header className="flex items-center gap-3">
        <h1 className="text-xl font-semibold">Overview</h1>
        <p className="text-sm text-muted-foreground" data-elanous-overview-summary>
          {panes.length === 0 ? 'No terminal panes are open.' : `${panes.length} ${panes.length === 1 ? 'pane' : 'panes'} · ${running} running · ${strip.length} ${strip.length === 1 ? 'needs' : 'need'} you`}
        </p>
        <button type="button" onClick={() => openChooser(null)} className="ml-auto rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90" data-elanous-new-pane>
          New pane
        </button>
      </header>
      {error && <p role="status" className="text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="text-sm text-muted-foreground" data-elanous-overview-notice>{notice}</p>}

      <section aria-label="Needs you" data-elanous-needs-you-strip={strip.length} className="rounded-lg border border-border">
        <h2 className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Needs you {strip.length > 0 ? `(${strip.length})` : ''}</h2>
        {strip.length === 0 ? <p className="px-3 py-2 text-sm text-muted-foreground">Nothing needs you.</p> : (
          <ul className="divide-y divide-border">
            {strip.map((pane) => (
              <li key={pane.terminalId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-elanous-strip-item={pane.terminalId} data-pane-state={pane.state} data-pane-source={pane.source}>
                <Dot state={pane.state} />
                <span className="font-medium">{projectName(pane)}</span>
                <span className="text-xs text-muted-foreground">{pane.runtime === 'eln' ? 'Elanous' : 'Terminal'} {shortId(pane.terminalId)}</span>
                <span className="text-xs">{PANE_STATE_LABEL[pane.state]}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={pane.reason}>{pane.reason}</span>
                {pane.state === 'needs-approval' && pane.runtime === 'eln' && <>
                  <button type="button" onClick={() => void send(pane, { kind: 'approve' })} className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted" data-elanous-strip-approve>Approve</button>
                  <button type="button" onClick={() => void send(pane, { kind: 'deny' })} className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted" data-elanous-strip-deny>Deny</button>
                </>}
                {(pane.state !== 'needs-approval' || pane.runtime !== 'eln') && (
                  <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); void send(pane, { kind: 'reply', text: replies[pane.terminalId] ?? '' }); }}>
                    <input aria-label={`Reply to ${projectName(pane)} ${shortId(pane.terminalId)}`} value={replies[pane.terminalId] ?? ''}
                      onChange={(e) => setReplies((r) => ({ ...r, [pane.terminalId]: e.target.value }))}
                      placeholder="Type a reply…" className="w-48 rounded border border-border bg-background px-2 py-0.5 text-xs" data-elanous-strip-reply />
                    <button type="submit" className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted">Send</button>
                  </form>
                )}
                <button type="button" onClick={() => openPane(pane)} className="rounded px-2 py-0.5 text-xs text-primary hover:underline">Open</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div data-elanous-slot="select" className="flex flex-col gap-5">
        {groups.length === 0 && <p className="text-sm text-muted-foreground">Open a folder as a project, then start a pane or a chat in it.</p>}
        {groups.map((group) => (
          <section key={group.project?.id ?? 'none'} aria-label={group.label} data-elanous-overview-group={group.project?.id ?? 'none'}>
            <div className="mb-2 flex items-center gap-2">
              {group.top && <Dot state={group.top} />}
              <h2 className="text-sm font-semibold">{group.label}</h2>
              <span className="text-xs text-muted-foreground">{group.panes.length} {group.panes.length === 1 ? 'pane' : 'panes'} · {group.chats.length} {group.chats.length === 1 ? 'chat' : 'chats'}</span>
              <button type="button" data-elanous-new-pane-here onClick={() => openChooser(group.project?.id ?? null)} className="ml-auto rounded border border-border px-2 py-0.5 text-xs hover:bg-muted">New pane here</button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {group.panes.map((pane) => (
                <article key={pane.terminalId} data-elanous-overview-tile={pane.terminalId} data-pane-state={pane.state} data-pane-source={pane.source}
                  className="flex min-h-36 flex-col rounded-lg border border-border bg-card">
                  <button type="button" onClick={() => openPane(pane)} className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-left text-xs hover:bg-muted">
                    <Dot state={pane.state} />
                    <span className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground" data-elanous-body-badge={pane.runtime ?? 'sh'}>{pane.runtime ?? 'term'}</span>
                    <span className="font-medium">{PANE_STATE_LABEL[pane.state]}</span>
                    <span className="ml-auto text-muted-foreground" title={pane.source === 'events' ? 'Reported by Elanous' : 'Read from the screen'}>{pane.source === 'events' ? 'reported' : 'screen'}</span>
                  </button>
                  <pre className="flex-1 overflow-hidden whitespace-pre-wrap break-all px-3 py-2 font-mono text-[11px] leading-4 text-muted-foreground">{pane.tail.join('\n') || ' '}</pre>
                  {pane.children.length > 0 && (
                    <ul className="border-t border-border px-3 py-1 text-[11px]" data-elanous-pane-children={pane.children.length}>
                      {pane.children.map((child) => <li key={child.id} className="truncate">↳ {child.label} <span className="text-muted-foreground">· {child.state}</span></li>)}
                    </ul>
                  )}
                  <div data-elanous-slot="handoff" hidden />
                  <div data-elanous-slot="receipt" hidden />
                </article>
              ))}
              {group.chats.map((chat) => (
                <button key={chat.id} type="button" onClick={() => openChat(chat)} data-elanous-overview-chat={chat.id}
                  className="flex min-h-20 flex-col items-start gap-1 rounded-lg border border-dashed border-border p-3 text-left text-sm hover:bg-muted">
                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Chat</span>
                  <span className="line-clamp-2">{chat.title}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>

      <section aria-label="Elans" data-elanous-overview-elans={body?.elans.items.length ?? 0} className="border-t border-border pt-4">
        <h2 className="mb-2 text-sm font-semibold">Elans</h2>
        {!body ? null : body.elans.items.length === 0
          ? <p className="text-sm text-muted-foreground">{body.elans.ok ? 'No Elans are working right now.' : 'Elans could not be loaded.'}</p>
          : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {body.elans.items.map((elan) => (
                <article key={elan.id} className="rounded-lg border border-border p-3 text-sm" data-elanous-overview-elan={elan.id}>
                  <div className="flex items-center gap-2"><Dot state="running" /><span className="truncate font-medium">{elan.title}</span></div>
                  <p className="mt-1 text-xs text-muted-foreground">{elan.steps} {elan.steps === 1 ? 'organ' : 'organs'}</p>
                </article>
              ))}
            </div>
          )}
      </section>

      <OverviewUtilities daemonUp={body !== null} />

      {chooser && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[12vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) setChooser(null); }}>
          <div role="dialog" aria-modal="true" aria-label="New pane" className="w-full max-w-lg rounded-lg border border-border bg-background p-4 shadow-xl" data-elanous-new-pane-dialog>
            <div className="mb-3 flex items-center gap-2">
              <h2 className="text-sm font-semibold">New pane</h2>
              <select aria-label="Project" value={chooser.projectId ?? ''} onChange={(e) => setChooser({ projectId: e.target.value || null })} className="ml-auto rounded border border-border bg-background px-2 py-1 text-xs">
                <option value="">No project (home folder)</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <PickerSupplyHint items={supply} onPick={(id) => void newPane(id)} busy={busy} />
            <p className="mt-3 text-[11px] text-muted-foreground">The pane starts in the project&apos;s folder. Any folder works — git is not needed.</p>
          </div>
        </div>
      )}
    </div>
  );
}
