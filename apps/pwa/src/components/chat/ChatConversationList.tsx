'use client';

// WEB-CHAT-MINIMAL-SURFACE (대표 11-17 정정 2): the chat sidebar is session management only — one «새 대화», search, the
// list, and per conversation «정보» (the full id, copyable) and «삭제». Projects were removed from the chat screen
// (backup: tag archive/pwa-pre-minimal-20261117).
// DESKTOP-MENU-TREE-V1 (대표 12-03 22:31): inside the desktop window only, Chats is multi-project — grouped by project
// (folder = project) with an Apps slot under a project that has an app, then «No project»; operational sessions (hands,
// seats, pinned workers) are left out. The lists are graphs/policies/desktop-menu-tree.yaml.
// CHAT-LIST-ONLY-MINE (대표 12-30): on every screen the list holds only what is the person's; the computer's own work stands
// under one folded line, «System records», read when it is opened. Nothing is removed.
// DESKTOP-PROJECT-CHATS (대표 12-04 08:13): the current project leads and stays open, other groups fold (remembered), a chat
// of another project switches the page to that project, and each project row starts a New chat in it
// (rules: lib/project-chat-list.ts).
// DESKTOP-NEW-PROJECT (대표 12-06 16:5x · §5g): «New project» under New terminal (open a folder or type a name) and, in a
// chat's ⋯ menu, «Move to project» (the conversation's projectId changes · PATCH /v1/sessions/store/:id).
// DESKTOP-TERM-SPLIT · DESKTOP-SHELL-REDESIGN §3a: a project's live terminal panes are listed under it too (body badge ·
// status dot · ended ones folded into «n ended»), and «New terminal» opens a pane on the agent picker.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppWindow, Check, ChevronDown, ChevronRight, Copy, Folder, FolderInput, MoreHorizontal, Pencil, Plus, Search, SquareTerminal, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { chooseForNextPage, generateSessionId } from '@/lib/daemon-session';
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
import { defaultLauncher } from '@/lib/terminal-pane-tree';
import { AgentMenu } from '@/components/terminal/AgentMenu';
import { useSessionListAway, useSessionListError, useSessionListReceived, useSessions } from '@/lib/use-sessions';
import { cardToSummary, getSessionsService, type SessionSummary } from '@/lib/sessions-service';
import { SessionsStoreApi, type SessionStoreCard } from '@/lib/sessions-store-api';
import { NoFinger } from '@/lib/hq-outside-finger';
import { SessionDeleteConfirm } from './SessionDeleteConfirm';
import { NewProjectButton } from './NewProjectButton';
import { useKorean, useWords } from '@/lib/screen-words';
import { moveChatToProject } from '@/lib/new-project';
import { moveTargets } from '../../../../../src/maturity/desktop-new-project';
import { NEW_CHAT_EVENT, projectDesktopUrl, type DesktopSpace } from '@/lib/desktop-space';
import { startNewChat } from '@/lib/new-chat';
import { DESKTOP_MENU_TREE, useDesktopShell } from '@/lib/desktop-menu-tree';
import { projectStatus } from '@/lib/desktop-home';
import { StatusDot } from '@/components/home/StatusDot';
import { useRunningChats } from '@/lib/running-chats';
import { runningFromServer } from '@/lib/running-from-server';
import { SubscriptionMeter } from '@/components/home/SubscriptionMeter';
import { useLeftMenu } from '@/lib/left-menu';
import { useDesktopView, useDesktopViewParts } from '@/lib/use-desktop-view';
import {
  groupChatsByProject,
  type DesktopProjectFacts,
} from '../../../../../src/maturity/desktop-menu-tree';

import { SameChats, foldSame } from './same-chats';
import { byDay, conversationTime, conversationTitle } from './conversation-list-labels';
import { samePane } from '@/lib/desktop-work-embed';
import { useConversationTerminals } from './useConversationTerminals';
import { botCallName, botNames } from '@/lib/bot-called';
import { chatName } from '@/lib/shared-name';
import { OtherComputersChats } from './OtherComputersChats';
import { useOtherComputer } from '@/lib/other-computers';
import { RowPicture } from '@/components/share/RowPicture';

export { conversationTime, conversationTitle, plainTitle } from './conversation-list-labels';

function chatStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage ?? null; } catch { return null; }
}

const ROWS_ON_A_SCREEN = 12; // not-policy: rows of about 60 px on the page of a phone

type CardFacts = Partial<Pick<SessionStoreCard, 'projectId' | 'answeredBy' | 'shared' | 'automation' | 'preview' | 'createdAt'>>;
const cardFacts = (cards: readonly SessionStoreCard[]): Record<string, CardFacts> => Object.fromEntries(cards.map((card) => [card.id, {
  ...(card.projectId ? { projectId: card.projectId } : {}),
  ...(card.preview ? { preview: card.preview } : {}),
  ...(card.answeredBy ? { answeredBy: card.answeredBy } : {}),
  ...(card.shared ? { shared: card.shared } : {}),
  ...(card.automation ? { automation: card.automation } : {}),
  createdAt: card.createdAt,
}]));

export function ChatConversationList({ onSelect, desktopMode, waits = false, question = null, page }: { onSelect?: () => void; /** The list is a page of its own; `onBack` leads to the chat it was opened from. */ page?: { onBack?: () => void }; desktopMode?: DesktopSpace; /** The open chat has a question for the person. */ waits?: boolean; /** Its card, where this list lies over the chat. */ question?: ReactNode }) {
  const daemon = useDaemon();
  const t = useWords();
  const korean = useKorean();
  const inMenu = useLeftMenu() !== null;
  const sessions = useSessions({ activePoll: true });
  const sessionListError = useSessionListError();
  const away = useSessionListAway();
  const receivedList = useSessionListReceived();
  // DESKTOP-SIMPLE-MODE · Running — conversations with a turn in flight, on top with a dot; gone when the turn ends.
  const here = useRunningChats();
  // An answer another device asked for is «working» here too: the computer says so with the list.
  const running = runningFromServer(receivedList, sessions, here);
  const [titles, setTitles] = useState<Record<string, string>>({});
  // DESKTOP-MENU-TREE-V1 — the desktop window groups Chats by project and leaves operational sessions out.
  const shell = useDesktopShell();
  // One chat is marked: with a chat of the other computer in sight, none of this one's.
  const inSight = useOtherComputer(shell.desktop)?.open ? null : daemon.sessionId;
  const [desktopView] = useDesktopView();
  const [viewParts] = useDesktopViewParts();
  const [cards, setCards] = useState<Record<string, CardFacts>>({});
  const [bots, setBots] = useState<ReadonlyMap<string, { displayName: string }>>(new Map());
  const [projects, setProjects] = useState<DesktopProjectFacts[]>([]);
  const [systemCount, setSystemCount] = useState(0);
  const [systemRows, setSystemRows] = useState<SessionSummary[] | null>(null); // null: folded
  const [systemIds, setSystemIds] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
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
    void daemon.client.fetchJson<{ sessions: SessionStoreCard[]; system?: number }>('/v1/sessions/store').then((body) => {
      if (!alive) return;
      setSystemCount(body.system ?? 0);
      setTitles((current) => ({ ...current, ...Object.fromEntries((body.sessions ?? []).map((card) => [card.id, card.title])) }));
      setCards((current) => ({ ...current, ...cardFacts(body.sessions ?? []) }));
      if (body.sessions?.some((card) => card.answeredBy)) void botNames(daemon.client).then((read) => { if (alive && read) setBots(read); });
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
  const { terminalRowsFor, openTerminal, newTerminalIn, agentMenu, setAgentMenu, agentLaunchers, lastAgent, pickAgent } =
    useConversationTerminals({ client: daemon.client, desktop: shell.desktop, currentProject, desktopMode, onSelect, getStorage: chatStorage });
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
    try { const kept = chatStorage(); if (kept) chooseForNextPage(kept, move.slotKey, move.sessionId); } catch { /* the target page opens its remembered chat */ }
    onSelect?.();
    const url = new URL(move.url, window.location.href);
    window.location.assign(samePane(projectDesktopUrl(url, newChat)));
  };
  const systemOpen = systemRows !== null;
  const readSystem = async () => {
    try {
      const body = await daemon.client.fetchJson<{ sessions?: SessionStoreCard[] }>('/v1/sessions/store?system=only');
      const rows = body.sessions ?? [];
      setTitles((current) => ({ ...current, ...Object.fromEntries(rows.map((card) => [card.id, card.title])) }));
      setCards((current) => ({ ...current, ...cardFacts(rows) }));
      setSystemIds((known) => new Set([...known, ...rows.map((card) => card.id)]));
      setSystemRows((open) => open === null ? null : rows.map(cardToSummary));
    } catch { setSystemRows(null); setNotice(t('Could not load chats.')); }
  };
  // A record renamed or removed while the line is open: read again, as the list above is.
  useEffect(() => { if (systemOpen) void readSystem(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [systemOpen, sessions]);

  // A record opened from «System records» and answered now stays there. One the list does not hold is asked about; a chat too new to be stored is the person's.
  const unlisted = running.map((chat) => chat.sessionId).filter((id) => !sessions.some((s) => s.id === id) && !systemIds.has(id)).join(' ');
  useEffect(() => {
    if (!unlisted || typeof window === 'undefined') return;
    let alive = true;
    for (const id of unlisted.split(' ')) void daemon.client.fetchJson<{ sessions?: SessionStoreCard[] }>(`/v1/sessions/store?id=${encodeURIComponent(id)}`).then((body) => {
      if (alive && body.sessions?.some((card) => card.id === id && card.system)) setSystemIds((known) => new Set([...known, id]));
    }).catch(() => {});
    return () => { alive = false; };
  }, [daemon.client, unlisted]);

  // Whose a chat is, the computer that keeps it says; its words do not.
  const filtered = [...sessions]
    .filter((s) => `${conversationTitle(s, titles[s.id])} ${s.lastMsgPreview ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => Date.parse(b.lastTurnAt) - Date.parse(a.lastTurnAt));

  // A chat that is being answered stands once, above the others. A search shows it only when it matches.
  const runningChatIds = new Set(running.map((chat) => chat.sessionId));
  const onTop = running.filter((chat) => !query.trim() ? !systemIds.has(chat.sessionId) : filtered.some((s) => s.id === chat.sessionId));
  const below = filtered.filter((s) => !runningChatIds.has(s.id));

  const start = () => {
    startNewChat(daemon.setSessionId);
    onSelect?.();
  };

  const copyId = async (id: string) => {
    try { await navigator.clipboard.writeText(id); setCopied(id); setTimeout(() => setCopied(null), 1200); } catch { /* the id stays selectable */ }
  };

  const saveTitle = async (id: string) => {
    const title = draftTitle.trim();
    if (!title) { setRenameError(t('Enter a name')); return; }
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
    const label = projectId ? projects.find((p) => p.id === projectId)?.name ?? t('the project') : t('No project');
    setNotice(t('Moved to {name}', { name: label }));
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
      setNotice(result?.deleted === false ? t('Already deleted · the list is refreshed') : null);
      // The open conversation was deleted: continue in a new, empty one. Checked when the answer arrives — a switch
      // made meanwhile is kept, and a switch onto the deleted one is moved off it.
      if (activeRef.current === deleting.id) start();
      setDeleting(null);
      setMenuFor(null);
      void getSessionsService(daemon.client).forceRefresh();
    } catch (error) {
      // Kept open with the reason: nothing was removed.
      setDeleteError(error instanceof NoFinger ? t('Your finger could not be checked. Please press once more.') : error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const rowName = (s: SessionSummary): string => chatName(conversationTitle(s, titles[s.id]), t, cards[s.id]?.createdAt);

  const renderSession = (s: SessionSummary, groupProject?: string | null, row?: Extract<ProjectSessionRow<SessionSummary>, { kind: 'chat' }>) => {
    // In the left menu a conversation is one line, as the names above it; when it was and how long it is stand in its hint.
    const answered = bots.get(cards[s.id]?.answeredBy ?? '');
    const bot = answered && botCallName(answered.displayName);
    const shared = cards[s.id]?.shared;
    const name = rowName(s);
    const who = [bot, shared && t('Shared'), cards[s.id]?.automation && t('Ran by itself'), shared?.asked, conversationTime(s.lastTurnAt, undefined, korean)].filter(Boolean).join(' · ');
    const count = ` · ${t('{count} messages', { count: s.msgCount })}`;
    const when = who + count;
    const runs = runningChatIds.has(s.id);
    const state = (s.turn === 'waiting-for-you' || (waits && daemon.sessionId === s.id)) ? <span data-elanous-row-waits className="font-medium text-link">{s.turn === 'waiting-for-you' ? t('waiting') : t('Needs your answer')}</span>
      : runs ? <span className="inline-flex items-center gap-1.5"><StatusDot status="running" label={t('Running')} />{t('working')}</span> : null;
    return (
    <li key={s.id} className={shared?.picture && !inMenu ? 'relative [&>button:first-child]:pl-14' : 'relative'}>
      <button type="button" {...(runs ? { 'data-elanous-running-chat': s.id } : {})} aria-current={inSight === s.id ? 'page' : undefined} onClick={() => {
        if (groupProject !== undefined) { openIn(groupProject, s.id); return; }
        daemon.setSessionId(s.id); onSelect?.();
      }} title={inMenu ? `${name} · ${when}` : undefined} className={`w-full rounded-lg ${inMenu && !row ? 'flex h-7 items-center' : inMenu ? 'py-1.5' : 'py-2.5'} pl-3 pr-9 text-left transition-colors ${inSight === s.id ? 'bg-primary/10 text-primary ring-1 ring-inset ring-primary/25' : 'text-foreground hover:bg-muted'}`}>
        <span className={`block truncate ${inMenu ? 'text-[13px]' : 'text-sm'} font-medium`}>{name}{inMenu && !row && state && <span className="font-normal text-muted-foreground"> · {state}</span>}{inMenu && !row && !state && bot && <span data-elanous-answered-by className="font-normal text-muted-foreground"> · {bot}</span>}</span>
        {row && <span className="mt-1 flex items-center gap-1">
          <span data-elanous-body-badge={row.badge} className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground">{row.badge}</span>
          <StatusDot status={row.status} label={t(row.status)} />
        </span>}
        {(!inMenu || row) && <span className="mt-1 block truncate text-xs text-muted-foreground">{state ?? <>{who}<span data-elanous-row-count>{count}</span></>}</span>}
      </button>
      {shared?.picture && !inMenu && <span className="pointer-events-none absolute left-2 top-2.5 z-10"><RowPicture id={shared.picture} size={shared.size} /></span>}
      <button type="button" data-elanous-conversation-menu-toggle aria-label={t('Chat options')} aria-expanded={menuFor === s.id} onClick={() => setMenuFor((open) => open === s.id ? null : s.id)} className={`absolute right-1.5 ${inMenu && !row ? 'top-0.5' : 'top-2'} rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground`}>
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {menuFor === s.id && (
        <div role="menu" data-elanous-conversation-menu className={`mt-1 space-y-1 rounded-lg border border-border bg-popover p-1.5 shadow-md ${inMenu ? 'text-[13px]' : 'text-sm'}`}>
          {renaming === s.id ? (
            <div className="space-y-1">
              <input aria-label={t('Chat name')} value={draftTitle} maxLength={120}
                onChange={(event) => setDraftTitle(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void saveTitle(s.id); }}
                className="w-full rounded border border-border bg-background px-2 py-1" />
              {renameError && <p role="alert" className="text-rose-600">{renameError}</p>}
              <div className="flex gap-2">
                <button type="button" disabled={busy} onClick={() => void saveTitle(s.id)}>{t('Save')}</button>
                <button type="button" onClick={() => { setRenaming(null); setRenameError(null); }}>{t('Cancel')}</button>
              </div>
            </div>
          ) : (
            <button type="button" role="menuitem" onClick={() => { setRenaming(s.id); setDraftTitle(conversationTitle(s, titles[s.id])); setRenameError(null); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-secondary">
              <Pencil className="h-4 w-4" aria-hidden="true" /> {t('Rename')}
            </button>
          )}
          {shell.desktop && (moving === s.id ? (
            <div className="space-y-1" data-elanous-move-to-project={s.id}>
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t('Move to project')}</div>
              {(() => {
                const targets = moveTargets(projects, cards[s.id]?.projectId ?? null);
                if (targets.length === 0) return <p className="text-muted-foreground">{t('No project yet — use New project above.')}</p>;
                return targets.map((target) => (
                  <button key={target.projectId ?? 'none'} type="button" role="menuitem" disabled={busy} data-elanous-move-target={target.projectId ?? 'none'}
                    onClick={() => void moveTo(s.id, target.projectId)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-secondary disabled:opacity-50">
                    <Folder className="h-4 w-4" aria-hidden="true" /> <span className="truncate">{target.projectId ? target.label : t(target.label)}</span>
                  </button>
                ));
              })()}
              {moveError && <p role="alert" className="text-rose-600">{moveError}</p>}
              <button type="button" onClick={() => { setMoving(null); setMoveError(null); }}>{t('Cancel')}</button>
            </div>
          ) : (
            <button type="button" role="menuitem" onClick={() => { setMoving(s.id); setMoveError(null); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-secondary">
              <FolderInput className="h-4 w-4" aria-hidden="true" /> {t('Move to project')}
            </button>
          ))}
          <button type="button" role="menuitem" onClick={() => { setDeleteError(null); setMenuFor(null); setDeleting(s); if (daemon) void new SessionsStoreApi(daemon.client).prepareDelete(s.id).catch(() => undefined); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-rose-600 hover:bg-secondary">
            <Trash2 className="h-4 w-4" aria-hidden="true" /> {t('Delete')}
          </button>
          {/* For support only, so it is last and folded. */}
          <details data-elanous-chat-id className="border-t border-border text-muted-foreground">
            <summary className="flex cursor-pointer items-center rounded px-2 py-1.5 hover:bg-secondary">{t('Chat ID')}</summary>
            <div className="flex items-center gap-1.5 px-2">
              <span className="min-w-0 flex-1 select-all break-all font-mono text-xs">{s.id}</span>
              <button type="button" role="menuitem" aria-label={t('Copy chat ID')} onClick={() => void copyId(s.id)} className="inline-flex shrink-0 items-center justify-center rounded p-1.5 hover:bg-secondary">
                {copied === s.id ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
              </button>
            </div>
          </details>
        </div>
      )}
    </li>
  );
  };

  // Chats, multi-project (desktop): one group per project — its conversations, then its Apps slot when it has an app —
  // and «No project». A search keeps the groups that still have a match.
  // A search shows every chat it found.
  const renderRows = (rows: readonly SessionSummary[], project?: string | null): ReactNode[] =>
    (query.trim() ? [...rows] : foldSame(rows, (s) => JSON.stringify([rowName(s), cards[s.id]?.projectId ?? null]), Date.now())).map((row) => 'id' in row ? renderSession(row, project) : (
      <SameChats key={`same:${row[0]!.id}`} name={rowName(row[0]!)} count={row.length} held={row.some((s) => s.id === daemon.sessionId)} small={inMenu}>{row.map((s) => renderSession(s, project))}</SameChats>
    ));
  const unassignedTerminals = shell.desktop ? terminalRowsFor(null) : null;
  const groups = shell.desktop
    ? currentProjectFirst(groupChatsByProject(DESKTOP_MENU_TREE, filtered.map((s) => ({ ...s, ...(cards[s.id]?.projectId ? { projectId: cards[s.id]!.projectId } : {}) })), projects, { advanced: shell.advanced, includeNoProject: Boolean(unassignedTerminals && (unassignedTerminals.rows.length || unassignedTerminals.ended)) })
      .filter((group) => group.sessions.length > 0 || query.trim() === ''), currentProject)
    : null;
  // A project row opens the project (its remembered chat); a project's «+» starts a fresh chat in it.
  const openProjectChat = (projectId: string) => {
    // A full load: the project conversation binds from the address (/chat?project=<id>), read once on arrival.
    if (projectId === currentProject) return;
    const params = new URLSearchParams({ project: projectId });
    window.location.assign(samePane(projectDesktopUrl(new URL(`/app/chat/?${params}`, window.location.href))));
  };
  // Only a list that is longer than a screen needs its days said.
  const days = !inMenu && !groups && below.length > ROWS_ON_A_SCREEN ? byDay(below, (s) => Date.parse(s.lastTurnAt), Date.now()) : null;
  const currentKey = chatGroupKey(currentProject);
  const terminals = desktopMode === 'terminal';
  const asking = sessions.find((s) => s.id === daemon.sessionId);
  const rowSize = inMenu ? 'h-7 min-w-0 flex-1 text-[13px]' : 'w-full py-2 text-sm';
  // Alone in the menu, «No project» says nothing: its conversations stand there at once.
  const plain = inMenu && !terminals && groups?.length === 1 && groups[0]!.project === null;

  return (
    <nav aria-label={t(desktopMode === 'terminal' ? 'Sessions' : 'Chats')} className="flex h-full min-h-0 flex-col bg-background">
      {/* In the left menu the list stands under the names of the pages: its head is one row (the search opens under it), so conversations are in sight. */}
      <div className={inMenu ? 'relative shrink-0 border-b border-border px-2 py-1.5' : 'flex shrink-0 flex-col gap-3 border-b border-border p-3'}>
        {page && <div data-elanous-list-head className="flex min-h-11 items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">{t('Chats')}</h1>
          {page.onBack && <button type="button" data-elanous-list-back onClick={page.onBack} className="-mr-2 inline-flex min-h-11 items-center rounded-lg pl-2 text-base font-medium text-link hover:bg-muted">{t('Back to chat')}<ChevronRight className="h-5 w-5" aria-hidden="true" /></button>}
        </div>}
        <div className={inMenu ? 'flex items-center gap-1' : 'contents'}>
        {/* Each page has its own list: conversations on Chat, terminals on Terminal (대표 12-28). */}
        {!terminals && <button type="button" data-elanous-list-new onClick={start} className={`flex items-center gap-2 rounded-lg bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90 ${rowSize}`}>
          <Plus className="h-4 w-4" aria-hidden="true" /> {t('New chat')}
        </button>}
        {shell.desktop && desktopMode !== 'chat' && (
          <div className={inMenu ? 'min-w-0 flex-1' : 'relative'}>
            {/* DESKTOP-AGENT-DROPDOWN — one click shows the agents with their icons; a pick starts it in a new pane at once. */}
            <button type="button" onClick={() => setAgentMenu((open) => !open)} aria-haspopup="menu" aria-expanded={agentMenu}
              title={t('New terminal (⌘T) — Claude Code, Codex, Antigravity, Elanous or a shell')} data-new-terminal-menu-button
              className={`flex w-full items-center gap-2 rounded-lg border border-border px-3 font-medium text-foreground hover:bg-muted ${rowSize}`}>
              <SquareTerminal className="h-4 w-4" aria-hidden="true" /> {t('New terminal')} <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" /> <span className="ml-auto text-xs text-muted-foreground">{t('⌘T')}</span>
            </button>
            {agentMenu && <AgentMenu launchers={agentLaunchers} defaultId={defaultLauncher(agentLaunchers, lastAgent())} onPick={pickAgent} onClose={() => setAgentMenu(false)} />}
          </div>
        )}
        {inMenu && !terminals && <button type="button" aria-label={t('Search chats')} title={t('Search chats')} aria-expanded={searching} onClick={() => { setSearching(!searching); setQuery(''); }} data-elanous-chat-search-toggle
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border text-foreground hover:bg-muted">
          <Search className="h-4 w-4" aria-hidden="true" />
        </button>}
        {shell.desktop && <NewProjectButton desktop={shell.desktop} variant={inMenu ? 'icon' : 'sidebar'} {...(onSelect ? { onDone: onSelect } : {})} />}
        </div>
        {!terminals && (!inMenu || searching) && <label className={`flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-2.5 ${inMenu ? 'mt-1 h-7' : 'py-2'} focus-within:ring-2 focus-within:ring-ring`}>
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input autoFocus={inMenu} aria-label={t('Search chats')} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search chats')} className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
        </label>}
      </div>
      {notice && (
        <p role="status" data-elanous-delete-notice className="mx-3 mt-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">{notice}</p>
      )}
      {/* In the left menu every line is 28 px and the list is as high as whole lines: none is cut through its words at the end. */}
      <div className={inMenu ? 'min-h-0 flex-1 pt-1' : 'contents'}>
      <div data-elanous-chat-scroll style={inMenu ? { height: 'round(down, 100%, 28px)' } : undefined} className={inMenu ? 'h-full overflow-y-auto px-2' : 'min-h-0 flex-1 overflow-y-auto p-2'}>
        {!terminals && onTop.length > 0 && (
          <section aria-label={t('Running')} data-elanous-running-chats={onTop.length} className={inMenu ? undefined : 'mb-1'}>
            <ul className={inMenu ? undefined : 'space-y-1'}>
              {onTop.map((r) => {
                const s = sessions.find((x) => x.id === r.sessionId);
                if (s) return renderSession(s, shell.desktop ? cards[s.id]?.projectId ?? null : undefined);
                // Not in the list yet: its first words are still on their way.
                const title = titles[r.sessionId] ?? t('New chat');
                return (
                  <li key={r.sessionId}>
                    <button type="button" data-elanous-running-chat={r.sessionId} aria-current={inSight === r.sessionId ? 'page' : undefined}
                      onClick={() => { if (shell.desktop) openIn(cards[r.sessionId]?.projectId ?? null, r.sessionId); else { daemon.setSessionId(r.sessionId); onSelect?.(); } }}
                      className={`flex w-full items-center gap-2 rounded-lg px-3 text-left ${inMenu ? 'h-7 text-[13px]' : 'py-2 text-sm'} ${inSight === r.sessionId ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted'}`}>
                      <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                      {(sessions.find((s) => s.id === r.sessionId)?.turn === 'waiting-for-you' || (waits && daemon.sessionId === r.sessionId)) ? <span className="shrink-0 text-xs font-medium text-link">{sessions.find((s) => s.id === r.sessionId)?.turn === 'waiting-for-you' ? t('waiting') : t('Needs your answer')}</span> : <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"><StatusDot status="running" label={t('Running')} />{t('working')}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {shell.desktop && !terminals && <OtherComputersChats query={query} inMenu={inMenu} />}
        {shell.desktop && away && <p role="status" className="px-2 py-3 text-sm text-muted-foreground">{t('Opening Elanous again…')}</p>}
        {shell.desktop && sessionListError && !away && (
          <p role="alert" className="px-2 py-3 text-sm text-destructive">
            {`${t('Could not load chats.')} `}<button type="button" className="underline" onClick={() => void getSessionsService(daemon.client).forceRefresh()}>{t('Retry')}</button>
          </p>
        )}
        {sessions.length === 0 && !(groups && groups.length > 0) ? onTop.length > 0 ? null : (
          !shell.desktop || !sessionListError ? <p className="px-2 py-8 text-center text-sm text-muted-foreground">{t(terminals ? 'No terminal is open yet' : 'No chats yet')}</p> : null
        ) : groups && groups.length > 0 ? (
          <div className={inMenu ? undefined : 'space-y-3'} data-elanous-chat-groups>
            {groups.map((group) => {
              const key = chatGroupKey(group.project?.id);
              const name = group.project ? group.label : t(group.label);
              const open = plain || chatGroupOpen(collapsed, key, currentKey, query);
              const isCurrent = key === currentKey && (group.project !== null || currentProject === null);
              const Chevron = open ? ChevronDown : ChevronRight;
              return (
              <section key={key} aria-label={name} data-elanous-chat-group={group.project ? 'project' : 'no-project'}
                data-elanous-chat-group-current={isCurrent ? 'true' : undefined} data-elanous-chat-group-open={open ? 'true' : 'false'}>
                {!plain && <div className={`group flex items-center gap-0.5 rounded-md ${isCurrent && group.project ? 'bg-muted/60' : ''}`}>
                  <button type="button" onClick={() => toggleGroup(key)} disabled={key === currentKey}
                    aria-expanded={open} aria-label={t(open ? 'Collapse {name}' : 'Expand {name}', { name })}
                    className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40">
                    <Chevron className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  {group.project ? (
                    <button type="button" onClick={() => openProjectChat(group.project!.id)} title={t('Open {name}', { name })}
                      aria-current={isCurrent ? 'true' : undefined}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1.5 text-left text-xs font-semibold text-foreground hover:bg-muted">
                      <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="truncate">{group.label}</span>
                      {!open && !terminals && group.sessions.length > 0 && <span className="shrink-0 font-normal text-muted-foreground">{group.sessions.length}</span>}
                      {(() => {
                        // DESKTOP-HOME-FIRST-SCREEN — one dot and one word per project row.
                        const status = projectStatus(sessions.filter((s) => cards[s.id]?.projectId === group.project!.id).map((s) => ({
                          turn: waits && daemon.sessionId === s.id ? 'waiting-for-you' : s.turn,
                          running: runningChatIds.has(s.id),
                        })));
                        return <span data-elanous-project-status={status.word} className="ml-auto flex shrink-0 items-center gap-1 font-normal text-muted-foreground"><StatusDot status={status.status} />{t(status.word)}</span>;
                      })()}
                    </button>
                  ) : (
                    <div className="flex-1 px-1 py-1.5 text-xs font-semibold text-muted-foreground">{name}</div>
                  )}
                  {group.project && (
                    <>
                      <button type="button" onClick={() => newTerminalIn(group.project!.id)} data-elanous-project-new-terminal={group.project.id}
                        aria-label={t('New terminal in {name}', { name })} title={t('New terminal in {name} — pick Claude Code, Codex, Antigravity, Elanous or a shell', { name })}
                        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                        <SquareTerminal className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <Link href={projectScreenRoute(group.project.id) as never} data-elanous-project-details=""
                        aria-label={t('Project details: {name}', { name })} title={t('Project details — conversations, context files, outputs, organs')}
                        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                        <Folder className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </>
                  )}
                  {group.project && !terminals && (
                    <button type="button" onClick={() => openIn(group.project!.id, generateSessionId(), true)}
                      aria-label={t('New chat in {name}', { name })} title={t('New chat in {name}', { name })}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>}
                {open && (() => {
                  const projectId = group.project?.id ?? null;
                  if (desktopMode === 'chat') {
                    return <ul className={inMenu ? undefined : 'mt-1 space-y-0.5'}>{renderRows(group.sessions.filter((session) => !runningChatIds.has(session.id)), projectId)}</ul>;
                  }
                  const live = !projectId && unassignedTerminals ? unassignedTerminals : terminalRowsFor(projectId);
                  const rows = projectSessionRows(terminals ? [] : group.sessions.filter((session) => !runningChatIds.has(session.id)), live.rows, runningChatIds);
                  if (rows.length === 0 && live.ended === 0) return null;
                  return (
                    <ul className={inMenu ? undefined : 'mt-1 space-y-0.5'} data-elanous-terminal-sessions={live.rows.length}>
                      {rows.map((entry) => {
                        if (entry.kind === 'chat') return renderSession(entry.session, projectId, entry);
                        const row = entry.terminal;
                        return (
                          <li key={`terminal:${row.paneId}`}>
                            <button type="button" onClick={() => openTerminal(projectId, row.paneId)} data-elanous-terminal-session={row.launcher}
                              title={`${row.label} · ${t(row.status)}`}
                              className="flex w-full items-center gap-2 rounded-md py-1.5 pl-3 pr-2 text-left text-xs text-foreground hover:bg-muted">
                              <SquareTerminal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                              <span data-elanous-body-badge={row.badge} className="shrink-0 rounded border border-border px-1 font-mono text-[11px] text-muted-foreground">{row.badge}</span>
                              <span className="truncate">{row.label}</span>
                              <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground"><StatusDot status={row.status} label={t(row.status)} />{t(row.status)}</span>
                            </button>
                          </li>
                        );
                      })}
                      {live.ended > 0 && <li className="pl-3 text-[11px] text-muted-foreground" data-elanous-terminal-ended={live.ended}>{t('{count} ended', { count: live.ended })}</li>}
                    </ul>
                  );
                })()}
                {open && group.apps && (
                  <Link href={group.apps.route as never} data-elanous-chat-apps-slot
                    className={`${inMenu ? '' : 'mt-1 '}flex items-center gap-2 rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground`}>
                    <AppWindow className="h-3.5 w-3.5" aria-hidden="true" /> {t(group.apps.label)}
                  </Link>
                )}
              </section>
              );
            })}
          </div>
        ) : filtered.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-muted-foreground">{t('No matches')}</p>
        ) : days ? days.map((day) => (
          <section key={day.label} aria-label={t(day.label)} data-elanous-chat-day={day.label}>
            <h2 className="px-3 pb-1 pt-3 text-xs font-semibold text-muted-foreground">{t(day.label)}</h2>
            <ul className="space-y-1">{renderRows(day.rows)}</ul>
          </section>
        )) : (
          <ul className={inMenu ? undefined : 'space-y-1'}>
            {renderRows(below)}
          </ul>
        )}
        {!terminals && systemCount > 0 && !query.trim() && (
          <section aria-label={t('System records')} data-elanous-system-records={systemCount} className={inMenu ? undefined : 'mt-3'}>
            <button type="button" aria-expanded={systemOpen} onClick={() => setSystemRows(systemOpen ? null : [])}
              className={`flex w-full items-center gap-1.5 rounded-lg px-3 text-left text-muted-foreground hover:bg-muted ${inMenu ? 'h-7 text-[13px]' : 'min-h-11 text-sm'}`}>
              {systemOpen ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
              <span className="min-w-0 flex-1 truncate">{t('System records')}</span><span className="text-xs">{systemCount}</span>
            </button>
            {systemOpen && <ul className={inMenu ? undefined : 'space-y-1'}>{systemRows.map((s) => renderSession(s, shell.desktop ? cards[s.id]?.projectId ?? null : undefined))}</ul>}
          </section>
        )}
      </div>
      </div>
      {question && <section data-elanous-list-question aria-label={t('Needs your answer')} className="shrink-0 border-t border-border pt-2">
        <p className="truncate px-4 pb-1 text-sm font-medium">{asking ? rowName(asking) : titles[daemon.sessionId] || t('New chat')}</p>
        {question}
      </section>}
      {/* In a low window the conversations come first: the usage stands on Home too. */}
      {shell.desktop && (desktopView === 'full' || viewParts.usage) && <div className={inMenu ? '[@media(max-height:760px)]:hidden' : 'contents'}><SubscriptionMeter /></div>}
      <SessionDeleteConfirm open={deleting !== null} session={deleting} title={deleting ? titles[deleting.id] : undefined} busy={busy} error={deleteError} onCancel={() => { setDeleting(null); setDeleteError(null); }} onConfirm={() => void confirmDelete()} />
    </nav>
  );
}
