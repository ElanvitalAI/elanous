'use client';

// WEB-CHAT-MINIMAL-SURFACE (대표 11-17 정정 2): the chat sidebar is session management only — one «새 대화», search, the
// list, and per conversation «정보» (the full id, copyable) and «삭제». Projects were removed from the chat screen
// (backup: tag archive/pwa-pre-minimal-20261117).
// DESKTOP-MENU-TREE-V1 (대표 12-03 22:31): inside the desktop window only, Chats is multi-project — grouped by project
// (folder = project) with an Apps slot under a project that has an app, then «No project»; operational sessions (hands,
// seats, pinned workers) are left out. The lists are graphs/policies/desktop-menu-tree.yaml. A browser tab is unchanged.
// DESKTOP-PROJECT-CHATS (대표 12-04 08:13): the current project leads and stays open, other groups fold (remembered), a chat
// of another project switches the page to that project, and each project row starts a New chat in it
// (rules: lib/project-chat-list.ts).
// DESKTOP-NEW-PROJECT (대표 12-06 16:5x · §5g): «New project» under New terminal (open a folder or type a name) and, in a
// chat's ⋯ menu, «Move to project» (the conversation's projectId changes · PATCH /v1/sessions/store/:id).
// DESKTOP-TERM-SPLIT · DESKTOP-SHELL-REDESIGN §3a: a project's live terminal panes are listed under it too (body badge ·
// status dot · ended ones folded into «n ended»), and «New terminal» opens a pane on the agent picker.
import { useEffect, useRef, useState } from 'react';
import { AppWindow, Check, ChevronDown, ChevronRight, Copy, Folder, FolderInput, MoreHorizontal, Pencil, Plus, Search, SquareTerminal, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { forkSession, generateSessionId } from '@/lib/daemon-session';
import { projectScreenRoute } from '@/lib/project-screen';
import {
  chatGroupKey,
  chatGroupOpen,
  chatSwitchFor,
  currentProjectFromSearch,
  currentProjectFirst,
  projectSessionRows,
  type ProjectSessionRow,
  readCollapsedGroups,
  toggleCollapsedGroup,
  writeCollapsedGroups,
} from '@/lib/project-chat-list';
import {
  layoutWithNewPane,
  defaultLauncher,
  LAST_LAUNCHER_KEY,
  unknownLauncherStatuses,
  type DesktopTerminalLauncherStatus,
  loadPaneLayout,
  paneLeaves,
  projectTerminalRows,
  savePaneLayout,
  setFocus,
  terminalLaunchers,
  TERMINAL_PANES_CHANGED_EVENT,
  TERMINAL_PANES_EVENT,
  type PaneLiveness,
} from '@/lib/terminal-pane-tree';
import { centerTerminalPolicy, loadCenterTerminalState, saveCenterTerminalState } from '@/lib/center-terminal-split';
import { newSplitTerminalId } from '@/components/terminal/pane-split-state';
import { cellLayoutPolicy, requestOpenTerminal } from '@/lib/cell-layout';
import { DESKTOP_TERMINAL_LAUNCHERS_PATH, DESKTOP_TERMINAL_STATUS_PATH } from '../../../../../src/maturity/desktop-terminal-launchers';
import { AgentMenu } from '@/components/terminal/AgentMenu';
import { useSessionListError, useSessions } from '@/lib/use-sessions';
import { getSessionsService, type SessionSummary } from '@/lib/sessions-service';
import { SessionsStoreApi, type SessionStoreCard } from '@/lib/sessions-store-api';
import { SessionDeleteConfirm } from './SessionDeleteConfirm';
import { NewProjectButton } from './NewProjectButton';
import { moveChatToProject } from '@/lib/new-project';
import { moveTargets } from '../../../../../src/maturity/desktop-new-project';
import { DESKTOP_MODE_QUERY, NEW_CHAT_EVENT, NEW_CHAT_QUERY, type DesktopSpace } from '@/lib/desktop-space';
import { DESKTOP_MENU_TREE, useDesktopShell } from '@/lib/desktop-menu-tree';
import { projectStatus } from '@/lib/desktop-home';
import { StatusDot } from '@/components/home/StatusDot';
import { useRunningChats } from '@/lib/running-chats';
import { SubscriptionMeter } from '@/components/home/SubscriptionMeter';
import {
  desktopEntryShown,
  groupChatsByProject,
  isOperationalSession,
  type DesktopProjectFacts,
} from '../../../../../src/maturity/desktop-menu-tree';

export function conversationTitle(s: SessionSummary, title?: string): string {
  return plainTitle(title) || plainTitle(s.lastMsgPreview?.trim().split(/\r?\n/)[0]) || 'Chat';
}

/** SAMPLE-REHEARSAL-1208 — a title is plain words: the answer's markdown markers (heading #, quote >, list -, bold/italic
 *  stars and underscores, code ticks) never reach the chat list («이번 주 **R&D …», «# 이번 주 …» on camera). */
export function plainTitle(raw: string | undefined): string {
  return (raw ?? '').trim()
    .replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/u, '')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/gu, '$2')
    .replace(/\*\*|__/gu, '')
    .replace(/`([^`]*)`/gu, '$1')
    .trim();
}

export function conversationTime(iso: string, now = Date.now()): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(time).toLocaleDateString();
}

function chatStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage ?? null; } catch { return null; }
}

export function ChatConversationList({ onSelect, desktopMode }: { onSelect?: () => void; desktopMode?: DesktopSpace }) {
  const daemon = useDaemon();
  const sessions = useSessions({ activePoll: true });
  const sessionListError = useSessionListError();
  // DESKTOP-SIMPLE-MODE · Running — conversations with a turn in flight, on top with a dot; gone when the turn ends.
  const running = useRunningChats();
  const [titles, setTitles] = useState<Record<string, string>>({});
  // DESKTOP-MENU-TREE-V1 — the desktop window groups Chats by project and leaves operational sessions out.
  const shell = useDesktopShell();
  const [cards, setCards] = useState<Record<string, { projectId?: string; preview?: string }>>({});
  const [projects, setProjects] = useState<DesktopProjectFacts[]>([]);
  const [query, setQuery] = useState('');
  // DESKTOP-PROJECT-CHATS — the page's project and the groups folded on this device (read after mount: static export).
  const [currentProject, setCurrentProject] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SessionSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  // #38183 REVIEW-1: a delete that finds the conversation already gone (another device removed it) is said as such —
  // not as an error and not as a silent success.
  const [notice, setNotice] = useState<string | null>(null);
  // The open conversation at the moment a delete answers (the user may switch while it is in flight).
  const activeRef = useRef(daemon.sessionId);
  activeRef.current = daemon.sessionId;

  // #38183 REVIEW-1: an open conversation menu closes on Esc or on a press outside it (the menu and its toggle excepted).
  useEffect(() => {
    if (menuFor === null || typeof document === 'undefined') return;
    const doc = document; // the same object is unsubscribed, whatever `document` is at cleanup time
    // Captured and stopped: Esc closes only the top layer (this menu), not the phone drawer that holds the list
    // (ChatPanel listens to Esc on document too, and was subscribed first). «삭제» closes the menu before the confirm
    // dialog opens (#38333 REVIEW-1 ①), so while the dialog is up this listener is gone and Esc reaches the dialog.
    const onKey = (event: Event) => {
      // An Esc that ends a Korean (IME) composition belongs to the field being typed in, not to the menu.
      if ((event as KeyboardEvent).key !== 'Escape' || (event as KeyboardEvent).isComposing) return;
      event.stopPropagation();
      setMenuFor(null);
    };
    const onPress = (event: Event) => {
      const target = event.target as { closest?: (selector: string) => unknown } | null;
      if (typeof target?.closest === 'function' && target.closest('[data-elanous-conversation-menu],[data-elanous-conversation-menu-toggle]')) return;
      setMenuFor(null);
    };
    doc.addEventListener('keydown', onKey, true);
    doc.addEventListener('pointerdown', onPress);
    return () => { doc.removeEventListener('keydown', onKey, true); doc.removeEventListener('pointerdown', onPress); };
  }, [menuFor]);

  useEffect(() => {
    if (notice === null) return;
    // 출처: long enough to read one short line; the list itself already shows the result.
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Titles come from the session store; a failed read keeps the preview-based titles.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let alive = true;
    void daemon.client.fetchJson<{ sessions: SessionStoreCard[] }>('/v1/sessions/store').then((body) => {
      if (!alive) return;
      setTitles(Object.fromEntries((body.sessions ?? []).map((card) => [card.id, card.title])));
      setCards(Object.fromEntries((body.sessions ?? []).map((card) => [card.id, {
        ...(card.projectId ? { projectId: card.projectId } : {}),
        ...(card.preview ? { preview: card.preview } : {}),
      }])));
    }).catch(() => {});
    return () => { alive = false; };
  }, [daemon.client, sessions]);

  // Projects (one per opened folder) — only the desktop window groups by them. A failed read shows one flat group.
  useEffect(() => {
    if (!shell.desktop) return;
    let alive = true;
    void daemon.client.fetchJson<{ projects?: DesktopProjectFacts[] }>('/v1/projects').then((body) => {
      if (alive) setProjects(Array.isArray(body.projects) ? body.projects : []);
    }).catch(() => {});
    return () => { alive = false; };
  }, [daemon.client, shell.desktop]);
  useEffect(() => {
    if (!shell.desktop || typeof window === 'undefined') return;
    setCurrentProject(currentProjectFromSearch(window.location?.search ?? ''));
    setCollapsed(readCollapsedGroups(chatStorage()));
  }, [shell.desktop]);
  // Terminal sessions: the panes remembered per project on this device, with the daemon's liveness (re-read when the
  // terminal area changes them, and every running window while the list is on screen).
  const [paneTick, setPaneTick] = useState(0);
  const [liveness, setLiveness] = useState<ReadonlyMap<string, PaneLiveness> | null>(null);
  useEffect(() => {
    if (!shell.desktop || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    let alive = true;
    const refresh = () => {
      setPaneTick((n) => n + 1);
      void daemon.client.fetchJson<{ terminals?: PaneLiveness[] }>(DESKTOP_TERMINAL_STATUS_PATH).then((body) => {
        if (alive && Array.isArray(body.terminals)) setLiveness(new Map(body.terminals.map((t) => [t.terminalId, t])));
      }).catch(() => {});
    };
    refresh();
    window.addEventListener(TERMINAL_PANES_CHANGED_EVENT, refresh);
    const timer = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') refresh(); }, terminalLaunchers().panes.runningMs);
    return () => { alive = false; clearInterval(timer); window.removeEventListener(TERMINAL_PANES_CHANGED_EVENT, refresh); };
  }, [daemon.client, shell.desktop]);
  const terminalRowsFor = (projectId: string | null) => {
    void paneTick;
    const policy = terminalLaunchers();
    return projectTerminalRows(loadPaneLayout(chatStorage(), policy, projectId), policy.launchers, liveness, Date.now(), policy.panes.runningMs);
  };
  /** Show a terminal pane: in place on its project's page, else remember it as focused + the area open and load that page. */
  const openTerminal = (projectId: string | null, paneId: string) => {
    if (projectId === currentProject) {
      window.dispatchEvent(new CustomEvent(TERMINAL_PANES_EVENT, { detail: { action: 'focus', paneId } }));
      onSelect?.();
      return;
    }
    const policy = terminalLaunchers();
    const storage = chatStorage();
    const layout = loadPaneLayout(storage, policy, projectId);
    if (layout) savePaneLayout(storage, policy, projectId, setFocus(layout, paneId));
    // DESKTOP-CHAT-AS-CELL — the centre is cells now: ask that project's page to show this pane's PTY (its cell takes the focus).
    const terminalId = layout ? paneLeaves(layout.root).find((leaf) => leaf.id === paneId)?.terminalId ?? null : null;
    if (terminalId) requestOpenTerminal(storage, cellLayoutPolicy(), projectId, terminalId);
    onSelect?.();
    const url = new URL('/app/chat/', window.location.href);
    if (projectId) url.searchParams.set('project', projectId);
    if (desktopMode === 'terminal') url.searchParams.set(DESKTOP_MODE_QUERY, 'terminal');
    window.location.assign(url);
  };
  const newTerminal = () => {
    window.dispatchEvent(new CustomEvent(TERMINAL_PANES_EVENT, { detail: { action: 'new' } }));
    onSelect?.();
  };
  /**
   * DESKTOP-PROJECT-SESSION-LIST (DESKTOP-SHELL-REDESIGN §3a «New terminal here»): a new pane on the agent picker in that
   * project's folder — in place on its own page, else its remembered layout gains a picker pane and its page opens there.
   */
  const newTerminalIn = (projectId: string | null) => {
    if (projectId === currentProject) { newTerminal(); return; }
    const policy = terminalLaunchers();
    const storage = chatStorage();
    const mint = {
      pane: () => `pane-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`,
      terminal: () => newSplitTerminalId(Date.now(), Math.random()),
    };
    const layout = layoutWithNewPane(loadPaneLayout(storage, policy, projectId), mint, policy.panes.maxPanes);
    if (layout) savePaneLayout(storage, policy, projectId, layout);
    const center = centerTerminalPolicy();
    const state = loadCenterTerminalState(storage, center, projectId);
    saveCenterTerminalState(storage, center, projectId, { ...state, open: true, terminalId: state.terminalId ?? (layout ? paneLeaves(layout.root)[0]?.terminalId ?? null : null) });
    onSelect?.();
    window.location.assign(projectId ? `/app/chat/?project=${encodeURIComponent(projectId)}` : '/app/chat/');
  };
  // DESKTOP-AGENT-DROPDOWN — the agent menu: the policy's launchers at once, the daemon's installed / signed-in answer after.
  const [agentMenu, setAgentMenu] = useState(false);
  const [agentLaunchers, setAgentLaunchers] = useState<DesktopTerminalLauncherStatus[]>(() => unknownLauncherStatuses(terminalLaunchers()));
  useEffect(() => {
    if (!agentMenu) return;
    let live = true;
    void daemon.client.fetchJson<{ launchers?: DesktopTerminalLauncherStatus[] }>(DESKTOP_TERMINAL_LAUNCHERS_PATH)
      .then((body) => { if (live && Array.isArray(body.launchers) && body.launchers.length > 0) setAgentLaunchers(body.launchers); })
      .catch(() => { /* the menu stays usable with the policy's list */ });
    return () => { live = false; };
  }, [agentMenu, daemon.client]);
  const lastAgent = (): string | null => { try { return chatStorage()?.getItem(LAST_LAUNCHER_KEY) ?? null; } catch { return null; } };
  const pickAgent = (id: string) => {
    setAgentMenu(false);
    window.dispatchEvent(new CustomEvent(TERMINAL_PANES_EVENT, { detail: { action: 'new', launcher: id } }));
    onSelect?.();
  };
  const toggleGroup = (key: string) => setCollapsed((current) => {
    const next = toggleCollapsedGroup(current, key);
    writeCollapsedGroups(chatStorage(), next);
    return next;
  });
  /** Open `sessionId` of `projectId` (null = «No project»): the same project switches in place, another loads its page. */
  const openIn = (projectId: string | null, sessionId: string, newChat = false) => {
    if (newChat && projectId === currentProject) window.dispatchEvent(new Event(NEW_CHAT_EVENT));
    const move = chatSwitchFor(currentProject, projectId, sessionId);
    if (move.kind === 'switch') { daemon.setSessionId(move.sessionId); onSelect?.(); return; }
    try { chatStorage()?.setItem(move.slotKey, move.sessionId); } catch { /* the target page opens its remembered chat */ }
    onSelect?.();
    const url = new URL(move.url, window.location.href);
    if (newChat) url.searchParams.set(NEW_CHAT_QUERY, '');
    else if (desktopMode === 'terminal') url.searchParams.set(DESKTOP_MODE_QUERY, 'terminal');
    window.location.assign(url);
  };
  const showOperational = !shell.desktop || desktopEntryShown(DESKTOP_MENU_TREE.chats.operational, { advanced: shell.advanced });

  const personal = sessions
    .filter((s) => showOperational || !isOperationalSession(DESKTOP_MENU_TREE, { id: s.id, title: titles[s.id], preview: cards[s.id]?.preview ?? s.lastMsgPreview }));
  const filtered = [...personal]
    .filter((s) => `${conversationTitle(s, titles[s.id])} ${s.lastMsgPreview ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => Date.parse(b.lastTurnAt) - Date.parse(a.lastTurnAt));

  const start = () => {
    window.dispatchEvent(new Event(NEW_CHAT_EVENT));
    daemon.setSessionId(forkSession());
    onSelect?.();
  };

  const copyId = async (id: string) => {
    try { await navigator.clipboard.writeText(id); setCopied(id); setTimeout(() => setCopied(null), 1200); } catch { /* the id stays selectable */ }
  };

  const saveTitle = async (id: string) => {
    const title = draftTitle.trim();
    if (!title) { setRenameError('Enter a name'); return; }
    setBusy(true);
    setRenameError(null);
    try {
      await new SessionsStoreApi(daemon.client).rename(id, title);
      setTitles((current) => ({ ...current, [id]: title }));
      setRenaming(null);
      setMenuFor(null);
      void getSessionsService(daemon.client).forceRefresh();
    } catch (error) {
      setRenameError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  };

  /** «Move to project»: the chat joins `projectId` (null = No project); the list regroups at once. */
  const moveTo = async (id: string, projectId: string | null) => {
    setBusy(true);
    setMoveError(null);
    const result = await moveChatToProject(daemon.client, id, projectId);
    setBusy(false);
    if (!result.ok) { setMoveError(result.message); void getSessionsService(daemon.client).forceRefresh(); return; }
    setCards((current) => {
      const { projectId: _old, ...rest } = current[id] ?? {};
      return { ...current, [id]: { ...rest, ...(projectId ? { projectId } : {}) } };
    });
    setMoving(null);
    setMenuFor(null);
    const label = projectId ? projects.find((p) => p.id === projectId)?.name ?? 'the project' : 'No project';
    setNotice(`Moved to ${label}`);
    void getSessionsService(daemon.client).forceRefresh();
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(null);
    // A notice left from the previous delete must not sit next to this attempt's error.
    setNotice(null);
    try {
      const result = await new SessionsStoreApi(daemon.client).delete(deleting.id);
      setNotice(result?.deleted === false ? 'Already deleted · the list is refreshed' : null);
      // The open conversation was deleted: continue in a new, empty one. Checked when the answer arrives — a switch
      // made meanwhile is kept, and a switch onto the deleted one is moved off it.
      if (activeRef.current === deleting.id) start();
      setDeleting(null);
      setMenuFor(null);
      void getSessionsService(daemon.client).forceRefresh();
    } catch (error) {
      // Kept open with the reason: nothing was removed.
      setDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const renderSession = (s: SessionSummary, groupProject?: string | null, row?: Extract<ProjectSessionRow<SessionSummary>, { kind: 'chat' }>) => (
    <li key={s.id} className="relative">
      <button type="button" aria-current={daemon.sessionId === s.id ? 'page' : undefined} onClick={() => {
        if (groupProject !== undefined) { openIn(groupProject, s.id); return; }
        daemon.setSessionId(s.id); onSelect?.();
      }} className={`w-full rounded-lg py-2.5 pl-3 pr-9 text-left transition-colors ${daemon.sessionId === s.id ? 'bg-primary/10 text-primary ring-1 ring-inset ring-primary/25' : 'text-foreground hover:bg-muted'}`}>
        <span className="block truncate text-sm font-medium">{conversationTitle(s, titles[s.id])}</span>
        {row && <span className="mt-1 flex items-center gap-1">
          <span data-elanous-body-badge={row.badge} className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground">{row.badge}</span>
          <StatusDot status={row.status} label={row.status} />
        </span>}
        <span className="mt-1 block truncate text-xs text-muted-foreground">{conversationTime(s.lastTurnAt)} · {s.msgCount} messages</span>
      </button>
      <button type="button" data-elanous-conversation-menu-toggle aria-label="Chat options" aria-expanded={menuFor === s.id} onClick={() => setMenuFor((open) => open === s.id ? null : s.id)} className="absolute right-1.5 top-2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {menuFor === s.id && (
        <div role="menu" data-elanous-conversation-menu className="mt-1 space-y-2 rounded-lg border border-border bg-popover p-2 text-xs shadow-md">
          <div>
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Chat ID</div>
            <div className="mt-1 flex items-center gap-1.5">
              <span className="min-w-0 flex-1 select-all break-all font-mono text-[11px]">{s.id}</span>
              <button type="button" role="menuitem" aria-label="Copy chat ID" onClick={() => void copyId(s.id)} className="shrink-0 rounded p-1 hover:bg-secondary">
                {copied === s.id ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
              </button>
            </div>
          </div>
          {renaming === s.id ? (
            <div className="space-y-1">
              <input aria-label="Chat name" value={draftTitle} maxLength={120}
                onChange={(event) => setDraftTitle(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void saveTitle(s.id); }}
                className="w-full rounded border border-border bg-background px-2 py-1" />
              {renameError && <p role="alert" className="text-rose-600">{renameError}</p>}
              <div className="flex gap-2">
                <button type="button" disabled={busy} onClick={() => void saveTitle(s.id)}>Save</button>
                <button type="button" onClick={() => { setRenaming(null); setRenameError(null); }}>Cancel</button>
              </div>
            </div>
          ) : (
            <button type="button" role="menuitem" onClick={() => { setRenaming(s.id); setDraftTitle(conversationTitle(s, titles[s.id])); setRenameError(null); }} className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-secondary">
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Rename
            </button>
          )}
          {shell.desktop && (moving === s.id ? (
            <div className="space-y-1" data-elanous-move-to-project={s.id}>
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Move to project</div>
              {(() => {
                const targets = moveTargets(projects, cards[s.id]?.projectId ?? null);
                if (targets.length === 0) return <p className="text-muted-foreground">No project yet — use New project above.</p>;
                return targets.map((target) => (
                  <button key={target.projectId ?? 'none'} type="button" role="menuitem" disabled={busy} data-elanous-move-target={target.projectId ?? 'none'}
                    onClick={() => void moveTo(s.id, target.projectId)} className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-secondary disabled:opacity-50">
                    <Folder className="h-3.5 w-3.5" aria-hidden="true" /> <span className="truncate">{target.label}</span>
                  </button>
                ));
              })()}
              {moveError && <p role="alert" className="text-rose-600">{moveError}</p>}
              <button type="button" onClick={() => { setMoving(null); setMoveError(null); }}>Cancel</button>
            </div>
          ) : (
            <button type="button" role="menuitem" onClick={() => { setMoving(s.id); setMoveError(null); }} className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-secondary">
              <FolderInput className="h-3.5 w-3.5" aria-hidden="true" /> Move to project
            </button>
          ))}
          <button type="button" role="menuitem" onClick={() => { setDeleteError(null); setMenuFor(null); setDeleting(s); }} className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-rose-600 hover:bg-secondary">
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
          </button>
        </div>
      )}
    </li>
  );

  // Chats, multi-project (desktop): one group per project — its conversations, then its Apps slot when it has an app —
  // and «No project». A search keeps the groups that still have a match.
  const unassignedTerminals = shell.desktop ? terminalRowsFor(null) : null;
  const runningChatIds = new Set(running.map((chat) => chat.sessionId));
  const groups = shell.desktop
    ? currentProjectFirst(groupChatsByProject(DESKTOP_MENU_TREE, filtered.map((s) => ({ ...s, ...(cards[s.id]?.projectId ? { projectId: cards[s.id]!.projectId } : {}) })), projects, { advanced: shell.advanced, includeNoProject: Boolean(unassignedTerminals && (unassignedTerminals.rows.length || unassignedTerminals.ended)) })
      .filter((group) => group.sessions.length > 0 || query.trim() === ''), currentProject)
    : null;
  // A project row opens the project (its remembered chat); a project's «+» starts a fresh chat in it.
  const openProjectChat = (projectId: string) => {
    // A full load: the project conversation binds from the address (/chat?project=<id>), read once on arrival.
    if (projectId === currentProject) return;
    const params = new URLSearchParams({ project: projectId });
    if (desktopMode === 'terminal') params.set(DESKTOP_MODE_QUERY, 'terminal');
    window.location.assign(`/app/chat/?${params}`);
  };
  const currentKey = chatGroupKey(currentProject);

  return (
    <nav aria-label={desktopMode === 'terminal' ? 'Sessions' : 'Chats'} className="flex h-full min-h-0 flex-col bg-background">
      <div className="shrink-0 space-y-3 border-b border-border p-3">
        <button type="button" onClick={start} className="flex w-full items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90">
          <Plus className="h-4 w-4" aria-hidden="true" /> New chat
        </button>
        {shell.desktop && desktopMode !== 'chat' && (
          <div className="relative">
            {/* DESKTOP-AGENT-DROPDOWN — one click shows the agents with their icons; a pick starts it in a new pane at once. */}
            <button type="button" onClick={() => setAgentMenu((open) => !open)} aria-haspopup="menu" aria-expanded={agentMenu}
              title="New terminal (⌘T) — Claude Code, Codex, Antigravity, Elanous or a shell" data-new-terminal-menu-button
              className="flex w-full items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium text-foreground hover:bg-muted">
              <SquareTerminal className="h-4 w-4" aria-hidden="true" /> New terminal <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" /> <span className="ml-auto text-xs text-muted-foreground">⌘T</span>
            </button>
            {agentMenu && <AgentMenu launchers={agentLaunchers} defaultId={defaultLauncher(agentLaunchers, lastAgent())} onPick={pickAgent} onClose={() => setAgentMenu(false)} />}
          </div>
        )}
        {shell.desktop && <NewProjectButton desktop={shell.desktop} {...(onSelect ? { onDone: onSelect } : {})} />}
        <label className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-2.5 py-2 focus-within:ring-2 focus-within:ring-ring">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input aria-label="Search chats" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
        </label>
      </div>
      {notice && (
        <p role="status" data-elanous-delete-notice className="mx-3 mt-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">{notice}</p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {running.length > 0 && (
          <section aria-label="Running" data-elanous-running-chats={running.length} className="mb-3">
            <h2 className="px-2 pb-1 text-xs font-semibold text-muted-foreground">Running</h2>
            <ul className="space-y-0.5">
              {running.map((r) => {
                const s = sessions.find((x) => x.id === r.sessionId);
                const title = s ? conversationTitle(s, titles[r.sessionId]) : (titles[r.sessionId] ?? 'New chat');
                return (
                  <li key={r.sessionId}>
                    <button type="button" data-elanous-running-chat={r.sessionId} aria-current={daemon.sessionId === r.sessionId ? 'page' : undefined}
                      onClick={() => { if (shell.desktop) openIn(cards[r.sessionId]?.projectId ?? null, r.sessionId); else { daemon.setSessionId(r.sessionId); onSelect?.(); } }}
                      className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ${daemon.sessionId === r.sessionId ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted'}`}>
                      <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                      <StatusDot status="running" label="Running" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {shell.desktop && sessionListError && (
          <p role="alert" className="px-2 py-3 text-sm text-destructive">
            Could not load chats. <button type="button" className="underline" onClick={() => void getSessionsService(daemon.client).forceRefresh()}>Retry</button>
          </p>
        )}
        {personal.length === 0 && !(groups && groups.length > 0) ? (
          !shell.desktop || !sessionListError ? <p className="px-2 py-8 text-center text-sm text-muted-foreground">No chats yet</p> : null
        ) : groups && groups.length > 0 ? (
          <div className="space-y-3" data-elanous-chat-groups>
            {groups.map((group) => {
              const key = chatGroupKey(group.project?.id);
              const open = chatGroupOpen(collapsed, key, currentKey, query);
              const isCurrent = key === currentKey && (group.project !== null || currentProject === null);
              const Chevron = open ? ChevronDown : ChevronRight;
              return (
              <section key={key} aria-label={group.label} data-elanous-chat-group={group.project ? 'project' : 'no-project'}
                data-elanous-chat-group-current={isCurrent ? 'true' : undefined} data-elanous-chat-group-open={open ? 'true' : 'false'}>
                <div className={`group flex items-center gap-0.5 rounded-md ${isCurrent && group.project ? 'bg-muted/60' : ''}`}>
                  <button type="button" onClick={() => toggleGroup(key)} disabled={key === currentKey}
                    aria-expanded={open} aria-label={open ? `Collapse ${group.label}` : `Expand ${group.label}`}
                    className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40">
                    <Chevron className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  {group.project ? (
                    <button type="button" onClick={() => openProjectChat(group.project!.id)} title={`Open ${group.label}`}
                      aria-current={isCurrent ? 'true' : undefined}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1.5 text-left text-xs font-semibold text-foreground hover:bg-muted">
                      <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="truncate">{group.label}</span>
                      {!open && group.sessions.length > 0 && <span className="shrink-0 font-normal text-muted-foreground">{group.sessions.length}</span>}
                      {(() => {
                        // DESKTOP-HOME-FIRST-SCREEN — one dot and one word per project row.
                        const status = projectStatus(group.sessions.map((s) => ({ updatedAt: s.lastTurnAt })), Date.now(), DESKTOP_MENU_TREE.home.projectActiveMs);
                        return <span data-elanous-project-status={status.word} className="ml-auto flex shrink-0 items-center gap-1 font-normal text-muted-foreground"><StatusDot status={status.status} />{status.word}</span>;
                      })()}
                    </button>
                  ) : (
                    <div className="flex-1 px-1 py-1.5 text-xs font-semibold text-muted-foreground">{group.label}</div>
                  )}
                  {group.project && (
                    <>
                      <button type="button" onClick={() => newTerminalIn(group.project!.id)} data-elanous-project-new-terminal={group.project.id}
                        aria-label={`New terminal in ${group.label}`} title={`New terminal in ${group.label} — pick Claude Code, Codex, Antigravity, Elanous or a shell`}
                        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                        <SquareTerminal className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <Link href={projectScreenRoute(group.project.id) as never} data-elanous-project-details=""
                        aria-label={`Project details: ${group.label}`} title={`Project details — conversations, context files, outputs, organs`}
                        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                        <Folder className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </>
                  )}
                  {group.project && (
                    <button type="button" onClick={() => openIn(group.project!.id, generateSessionId(), true)}
                      aria-label={`New chat in ${group.label}`} title={`New chat in ${group.label}`}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                {open && (() => {
                  const projectId = group.project?.id ?? null;
                  if (desktopMode === 'chat') {
                    return <ul className="mt-1 space-y-0.5">{group.sessions.map((session) => renderSession(session, projectId))}</ul>;
                  }
                  const terminals = !projectId && unassignedTerminals ? unassignedTerminals : terminalRowsFor(projectId);
                  const rows = projectSessionRows(group.sessions, terminals.rows, runningChatIds);
                  if (rows.length === 0 && terminals.ended === 0) return null;
                  return (
                    <ul className="mt-1 space-y-0.5" data-elanous-terminal-sessions={terminals.rows.length}>
                      {rows.map((entry) => {
                        if (entry.kind === 'chat') return renderSession(entry.session, projectId, entry);
                        const row = entry.terminal;
                        return (
                          <li key={`terminal:${row.paneId}`}>
                            <button type="button" onClick={() => openTerminal(projectId, row.paneId)} data-elanous-terminal-session={row.launcher}
                              title={`${row.label} · ${row.status}`}
                              className="flex w-full items-center gap-2 rounded-md py-1.5 pl-3 pr-2 text-left text-xs text-foreground hover:bg-muted">
                              <SquareTerminal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                              <span data-elanous-body-badge={row.badge} className="shrink-0 rounded border border-border px-1 font-mono text-[10px] text-muted-foreground">{row.badge}</span>
                              <span className="truncate">{row.label}</span>
                              <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground"><StatusDot status={row.status} label={row.status} />{row.status}</span>
                            </button>
                          </li>
                        );
                      })}
                      {terminals.ended > 0 && <li className="pl-3 text-[11px] text-muted-foreground" data-elanous-terminal-ended={terminals.ended}>{terminals.ended} ended</li>}
                    </ul>
                  );
                })()}
                {open && group.apps && (
                  <Link href={group.apps.route as never} data-elanous-chat-apps-slot
                    className="mt-1 flex items-center gap-2 rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                    <AppWindow className="h-3.5 w-3.5" aria-hidden="true" /> {group.apps.label}
                  </Link>
                )}
              </section>
              );
            })}
          </div>
        ) : filtered.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-muted-foreground">No matches</p>
        ) : (
          <ul className="space-y-1">
            {filtered.map((s) => renderSession(s))}
          </ul>
        )}
      </div>
      {shell.desktop && <SubscriptionMeter />}
      <SessionDeleteConfirm open={deleting !== null} session={deleting} busy={busy} error={deleteError} onCancel={() => { setDeleting(null); setDeleteError(null); }} onConfirm={() => void confirmDelete()} />
    </nav>
  );
}
