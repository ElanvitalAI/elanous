'use client';

// DESKTOP-OVERVIEW-GRID · DESKTOP-NEEDS-YOU-STRIP · DESKTOP-PICKER-SUPPLY-HINT (0.4.5 · 대표 12-04 08:13 · 10:14 · 10:15 ·
// 내부 문서 `DESKTOP-SHELL-REDESIGN` §4c) — the desktop's first screen: a «Needs you» strip (answer a pane from here),
// every terminal pane and chat grouped by project, then the Elans. Data = GET /v1/desktop/overview ⊕ /v1/projects ⊕ the
// session store ⊕ /v1/usage. Re-read on focus and every page.refresh_ms while visible — never while hidden.
//
// Each tile carries a "receipt" slot for done receipts and same-file notices (DESKTOP-PANE-RECEIPTS). The grid carries
// data-elanous-slot="select" for «promote these panes to an Elan organ» (DESKTOP-PROMOTE-TO-ORGAN).
import { NEW_CHAT_QUERY } from '@/lib/desktop-space';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PageFrame } from '@/components/shell/PageFrame';
import { Button } from '@/components/ui/button';
import { useKeysHere, useWords } from '@/lib/screen-words';
import { isDesktopUserAgent, useDesktopShell } from '@/lib/desktop-menu-tree';
import { NewProjectButton } from '@/components/chat/NewProjectButton';
import { GoalDraftCard, type GoalDraftAccept } from '@/components/goal/GoalDraftCard';
import { PracticeRow } from './PracticeRow';
import { draftGoal, markGoalStarted, rememberGoalRun, startGoal, type StartedGoal } from '@/lib/goal-entry';
import { generateSessionId } from '@/lib/daemon-session';
import { startInProject } from '@/lib/new-project';
import type { DraftAnswer } from '../../../../../src/copilot/entry';
import { takeWorkbenchHint, WORKBENCH_HINT } from '@/lib/workbench-hint';
import { DESKTOP_OVERVIEW, launchersFromMemory } from '@/lib/desktop-overview';
import { forkSession } from '@/lib/daemon-session';
import { writeSharePrefill } from '@/lib/share-prefill';
import { STATUS_COLOR } from '@/lib/desktop-home';
import { cellLayoutPolicy, requestOpenTerminal } from '@/lib/cell-layout';
import { PickerSupplyHint } from './PickerSupplyHint';
import { OverviewUtilities } from './OverviewUtilities';
import {
  DESKTOP_OVERVIEW_INPUT_PATH,
  DESKTOP_OVERVIEW_PANE_PATH,
  DESKTOP_OVERVIEW_PATH,
  PANE_STATE_DOT,
  PANE_STATE_LABEL,
  cardForDigit,
  cardsBesideStrip,
  continueCards,
  needsYouStrip,
  recentProjectId,
  askLauncherFor,
  overviewGroups,
  projectForFolder,
  type ContinueCard,
  type OverviewChat,
  type OverviewPane,
  type OverviewProject,
} from '../../../../../src/maturity/desktop-overview';
import { numberedLaunchers } from '@/lib/terminal-pane-tree';
import { pickerChoiceForKey, pickerChoices, pickerSupply, type UsageRowFacts } from '../../../../../src/maturity/desktop-picker-supply';
import { DESKTOP_TERMINAL_LAUNCHERS_PATH, type DesktopTerminalLauncherStatus } from '../../../../../src/maturity/desktop-terminal-launchers';

import type { DesktopPaneHandoff, DesktopPaneInbox } from '../../../../../src/maturity/desktop-pane-handoff';

import { DESKTOP_PANE_PROMOTION_PATH, type DesktopPanePromotion, type DesktopPromotedOrgan } from '../../../../../src/desktop-overview/pane-promotion';

interface OverviewBody {
  handoffs?: DesktopPaneInbox;
  panes: OverviewPane[];
  elans: { ok: boolean; items: { id: string; title: string; steps: number; lastTickAt: string }[]; organs?: readonly DesktopPromotedOrgan[]; error?: string };
}
interface StoreCard { id: string; title: string; projectId?: string; updatedAt: string; preview?: string }

const shortId = (id: string): string => id.replace(/^split-/, '').slice(-6);

function Dot({ state }: { state: OverviewPane['state'] }) {
  return <span aria-hidden className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLOR[PANE_STATE_DOT[state]] }} />;
}

function PaneHandoff({ handoff }: { handoff?: DesktopPaneHandoff }) {
  const t = useWords();
  if (!handoff) return null;
  return (
    <div className="border-t border-border px-3 py-2 text-xs">
      <div data-handoff-from={handoff.from} data-handoff-to={handoff.to} className="break-all font-medium">
        {t('Handoff')} {handoff.from} → {handoff.to}
      </div>
      <p data-handoff-message className="whitespace-pre-wrap break-words">{handoff.message}</p>
    </div>
  );
}

export function DesktopOverview() {
  const t = useWords(), keys = useKeysHere();
  const { client, setSessionId } = useDaemon();
  const shell = useDesktopShell();
  const [body, setBody] = useState<OverviewBody | null>(null);
  const [projects, setProjects] = useState<OverviewProject[]>([]);
  const [chats, setChats] = useState<OverviewChat[]>([]);
  const [usage, setUsage] = useState<UsageRowFacts[] | null>(null);
  const [error, setError] = useState('');
  const [chooser, setChooser] = useState<{ projectId: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  // DESKTOP-FIRST-SCREEN — the one main action and the «Continue where you left off» cards.
  const [ask, setAsk] = useState('');
  // COPILOT-ABSORB ① — a goal typed here gets the conductor's draft checks and one project pick (GoalDraftCard).
  const [goalDraft, setGoalDraft] = useState<{ text: string; draft: Extract<DraftAnswer, { kind: 'goal' }>; projectId: string | null } | null>(null);
  const [goalError, setGoalError] = useState('');
  const [askLauncher, setAskLauncher] = useState(DESKTOP_OVERVIEW.firstScreen.askDefault);
  // null = not chosen yet → the most recent card's project (t3code: the draft opens in the most recent project).
  const [askProject, setAskProject] = useState<string | null | undefined>(undefined);
  // The agents' readiness on the first screen itself (orca PreflightBanner · t3code «one ready agent is enough»), not only in the chooser.
  const [askReady, setAskReady] = useState<ReadonlyMap<string, DesktopTerminalLauncherStatus>>(new Map());
  useEffect(() => {
    let live = true;
    void client.fetchJson<{ launchers?: DesktopTerminalLauncherStatus[] }>(DESKTOP_TERMINAL_LAUNCHERS_PATH)
      .then((b) => {
        if (!live || !Array.isArray(b.launchers)) return;
        const ready = new Map(b.launchers.map((l) => [l.id, l]));
        setAskReady(ready);
        // The picked agent turned out not installed: the select moves to Elanous (what Start will use).
        setAskLauncher((picked) => askLauncherFor(picked, (id) => ready.get(id)?.installed, DESKTOP_OVERVIEW.firstScreen.askDefault));
      })
      .catch(() => { /* unknown = every agent offered, as before */ });
    return () => { live = false; };
  }, [client]);
  const [showOlder, setShowOlder] = useState(false);
  // DESKTOP-SIDE-PANEL-WORK — «Centre = your workbench · Right = tools and work status», once per install, in the desktop app.
  const [workbenchHint, setWorkbenchHint] = useState(false);
  useEffect(() => {
    if (typeof navigator === 'undefined' || !isDesktopUserAgent(navigator.userAgent)) return;
    setWorkbenchHint(takeWorkbenchHint(typeof localStorage === 'undefined' ? null : localStorage));
  }, []);
  const [showAll, setShowAll] = useState(false);
  const [selectedPanes, setSelectedPanes] = useState<readonly string[]>([]);
  const [promoting, setPromoting] = useState(false);
  const [promotion, setPromotion] = useState<DesktopPromotedOrgan | null>(null);
  const [promotionError, setPromotionError] = useState('');
  const overviewRead = useRef(0);
  const [launcherOf, setLauncherOf] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => { try { setLauncherOf(launchersFromMemory(window.localStorage)); } catch { /* no memory: badges from the panes */ } }, []);

  const load = useCallback(async () => {
    const read = ++overviewRead.current;
    const [o, p, s] = await Promise.allSettled([
      client.fetchJson<OverviewBody>(DESKTOP_OVERVIEW_PATH),
      client.fetchJson<{ projects?: OverviewProject[] }>('/v1/projects'),
      client.fetchJson<{ sessions?: StoreCard[] }>('/v1/sessions/store'),
    ]);
    if (read !== overviewRead.current) return;
    if (o.status === 'fulfilled') { setBody(o.value); setError(''); } else setError('The terminal panes could not be loaded.');
    if (p.status === 'fulfilled') setProjects(Array.isArray(p.value.projects) ? p.value.projects : []);
    if (s.status === 'fulfilled') {
      const cards = Array.isArray(s.value.sessions) ? s.value.sessions : [];
      setChats(cards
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

  // 'loading' = asked, no answer yet (nothing can be picked) · 'failed' = the daemon could not say (all pickable, said so).
  const [launcherStatus, setLauncherStatus] = useState<DesktopTerminalLauncherStatus[] | 'loading' | 'failed'>('loading');
  const launcherAsk = useRef(0);
  const chooserRef = useRef<HTMLDivElement>(null);
  const chooserHolderRef = useRef<HTMLDivElement>(null);
  const chooserOpen = chooser !== null;
  useEffect(() => { if (chooserOpen) chooserRef.current?.focus?.(); }, [chooserOpen]);
  useEffect(() => {
    if (!chooserOpen || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
    const outside = (event: MouseEvent): void => { if (chooserHolderRef.current && !chooserHolderRef.current.contains(event.target as Node)) setChooser(null); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [chooserOpen]);
  const openChooser = (projectId: string | null) => {
    setChooser({ projectId });
    // DESKTOP-SPLIT-AGENT-PICK — the same installed / signed-in facts as the split picker (one list everywhere · §4b).
    // Each opening asks again; only the latest answer counts (a late answer to an earlier opening is dropped).
    const ask = ++launcherAsk.current;
    setLauncherStatus('loading');
    void client.fetchJson<{ launchers?: DesktopTerminalLauncherStatus[] }>(DESKTOP_TERMINAL_LAUNCHERS_PATH)
      .then((b) => { if (ask === launcherAsk.current) setLauncherStatus(Array.isArray(b.launchers) ? b.launchers : 'failed'); })
      .catch(() => { if (ask === launcherAsk.current) setLauncherStatus('failed'); });
    void client.fetchJson<{ ok?: boolean; rows?: UsageRowFacts[] }>('/v1/usage')
      .then((u) => setUsage(u.ok === false ? [] : u.rows ?? []))
      .catch(() => setUsage([]));
  };

  const panes = body?.panes ?? [];
  const organs = body?.elans.ok && !error ? body.elans.organs ?? [] : [];
  const terminalIds = selectedPanes.filter((id) => panes.some((pane) => pane.terminalId === id));
  const membershipUnconfirmed = promotion !== null && !organs.some((organ) =>
    organ.id === promotion.id && organ.terminalIds.length === promotion.terminalIds.length &&
    promotion.terminalIds.every((id) => organ.terminalIds.includes(id)),
  );
  useEffect(() => {
    if (promotion && !membershipUnconfirmed) setPromotion(null);
  }, [promotion, membershipUnconfirmed]);
  const promote = async () => {
    if (promoting || terminalIds.length === 0) return;
    setPromoting(true);
    setPromotionError('');
    setPromotion(null);
    const selection: DesktopPanePromotion = { terminalIds };
    try {
      const receipt = await client.fetchJson<DesktopPromotedOrgan>(DESKTOP_PANE_PROMOTION_PATH, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(selection),
      });
      setPromotion({ ...receipt, terminalIds });
      setSelectedPanes([]);
      await load();
    } catch {
      setPromotionError(t('Promotion failed. The selected panes are still available.'));
    } finally {
      setPromoting(false);
    }
  };
  const inbox = useMemo(() => new Map(body?.handoffs?.items.map((handoff) => [handoff.to, handoff])), [body?.handoffs]);
  const strip = useMemo(() => needsYouStrip(panes, DESKTOP_OVERVIEW), [panes]);
  const groups = useMemo(() => overviewGroups(panes, chats, projects, DESKTOP_OVERVIEW), [panes, chats, projects]);
  const supply = useMemo(() => pickerChoices(pickerSupply(usage, DESKTOP_OVERVIEW), launcherStatus === 'loading' ? null : launcherStatus === 'failed' ? launcherStatus : numberedLaunchers(launcherStatus)), [usage, launcherStatus]);
  const pickBlocked = busy || launcherStatus === 'loading';
  const running = panes.filter((p) => p.state === 'running').length;
  const { cards: allCards, older } = useMemo(() => continueCards({ panes, chats, projects, launcherOf, now: Date.now() }, DESKTOP_OVERVIEW), [panes, chats, projects, launcherOf]);
  // The Needs you strip (right under the line) shows the waiting panes with their reply boxes — the cards leave them out.
  const cards = useMemo(() => cardsBesideStrip(allCards, strip), [allCards, strip]);
  const askProjectId = askProject === undefined ? recentProjectId(allCards) : askProject;

  /** Show a pane in its project's chat page: that page shows the PTY as its focus cell (adopted by id · DESKTOP-CHAT-AS-CELL). */
  const openPane = (pane: OverviewPane) => showTerminal(pane.terminalId, projectForFolder(pane.cwd, projects)?.id ?? null);
  const showTerminal = (terminalId: string, projectId: string | null) => {
    try { requestOpenTerminal(window.localStorage, cellLayoutPolicy(), projectId, terminalId); } catch { /* the page still opens on its own focus */ }
    window.location.assign(projectId ? `/app/chat/?project=${encodeURIComponent(projectId)}` : '/app/chat/');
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
      setNotice(t('Sent to {name}.', { name: pane.cwd ? pane.cwd.split(/[\\/]/).filter(Boolean).at(-1)! : t('the pane') }));
      void load();
    } catch {
      setNotice(t('The pane did not take the input. Open it to answer there.'));
    }
  };
  const newPane = async (launcher: string) => {
    if (!chooser) return;
    setBusy(true);
    try {
      const opened = await client.fetchJson<{ terminalId?: unknown }>(DESKTOP_OVERVIEW_PANE_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launcher, ...(chooser.projectId ? { projectId: chooser.projectId } : {}) }) });
      setChooser(null);
      // DESKTOP-SPLIT-AGENT-PICK — the picked agent opens in front of the person (was: a tile on Overview, one more click).
      if (typeof opened?.terminalId === 'string') { showTerminal(opened.terminalId, chooser.projectId); return; }
      void load();
    } catch {
      setNotice(t('The pane could not be opened.'));
    } finally { setBusy(false); }
  };

  /** Start a pane (a launcher in a project's folder): resume = continue the CLI's last session there · prompt = its first line. */
  const startPane = async (launcher: string, projectId: string | null, opts: { resume?: boolean; prompt?: string; fromPane?: string }) => {
    setBusy(true);
    setNotice('');
    try {
      const opened = await client.fetchJson<{ terminalId?: unknown }>(DESKTOP_OVERVIEW_PANE_PATH, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ launcher, ...(projectId ? { projectId } : {}), ...(opts.resume ? { resume: true } : {}), ...(opts.prompt ? { prompt: opts.prompt } : {}), ...(opts.fromPane ? { fromPane: opts.fromPane } : {}) }) });
      if (typeof opened?.terminalId === 'string') { showTerminal(opened.terminalId, projectId); return; }
      setNotice(t('The agent could not be started.'));
    } catch {
      setNotice(opts.resume ? t('That session\'s folder is no longer known, so it cannot be resumed. Start a new one instead.') : t('The agent could not be started.'));
    } finally { setBusy(false); }
  };
  /** «What do you want to do?» — Elanous answers in a new chat (the line waits in its box); a CLI that takes a prompt starts with it. */
  const toChat = (text: string, projectId: string | null) => {
    writeSharePrefill(text);
    setSessionId(forkSession());
    const query = new URLSearchParams({ [NEW_CHAT_QUERY]: '' });
    if (projectId) query.set('project', projectId);
    window.location.assign(`/app/chat/?${query}`);
  };
  const submitAsk = async () => {
    const text = ask.trim();
    // one goal at a time: while a draft card is open (or being drafted) the line waits in its box
    if (!text || busy || goalDraft) return;
    // A CLI the daemon reports as not installed never starts — Elanous (a chat) takes the line instead.
    const effective = askLauncherFor(askLauncher, (id) => askReady.get(id)?.installed, DESKTOP_OVERVIEW.firstScreen.askDefault);
    const launcher = DESKTOP_OVERVIEW.picker.launchers.find((l) => l.id === effective);
    if (!launcher || !launcher.promptArg) {
      // COPILOT-ABSORB ① — Elanous: the conductor drafts checks; a line it cannot check is a chat line (as before).
      setBusy(true); setGoalError('');
      const draft = await draftGoal(client, text, askProjectId);
      setBusy(false);
      if (draft.kind === 'goal') { setGoalDraft({ text, draft, projectId: askProjectId }); return; }
      toChat(text, askProjectId);
      return;
    }
    void startPane(launcher.id, askProjectId, { prompt: text });
  };
  // 1–9 open the matching card (its number badge) when the focus is not in a field (orca Landing's shortcut rows · paseo tooltips).
  const continueRef = useRef<(card: ContinueCard) => void>(() => undefined);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onKey = (event: KeyboardEvent): void => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (event.metaKey || event.ctrlKey || event.altKey || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || chooser) return;
      const card = cardForDigit(cards, event.key);
      if (card) { event.preventDefault(); continueRef.current(card); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cards, chooser]);
  /** ⏎ on the draft: the run starts in the picked project, and its chat opens (the Elan stage blooms there). */
  const acceptGoal = async (goal: { text: string; draft: Extract<DraftAnswer, { kind: 'goal' }> }, accepted: GoalDraftAccept) => {
    setBusy(true); setGoalError('');
    const started = await startGoal(client, { goal: goal.text, projectId: accepted.projectId, doneWhen: accepted.doneWhen, deliverable: goal.draft.deliverable });
    if (!started.ok) { setBusy(false); setGoalError(started.message); return; }
    await openProjectChat({ run: started.run, goal: goal.text, projectId: accepted.projectId, doneWhen: accepted.doneWhen, deliverable: goal.draft.deliverable }, accepted.projectName);
  };
  /** The run's project chat (its Elan stage blooms when the organ forms). */
  const openProjectChat = async (run: StartedGoal, name?: string) => {
    const { projectId } = run;
    const known = projects.find((p) => p.id === projectId);
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    // the project's fresh chat is where the goal (or the practice run) runs: its next lines are chat, not a new goal
    await startInProject(client, { id: projectId, name: name ?? known?.name ?? projectId }, { storage, newSessionId: () => { const id = generateSessionId(); markGoalStarted(storage, id); rememberGoalRun(storage, id, run); return id; }, go: (url) => window.location.assign(url) });
  };
  const continueCard = (card: ContinueCard) => {
    if (card.action === 'open') { openChat({ id: card.id, title: card.line, updatedAt: '', ...(card.projectId ? { projectId: card.projectId } : {}) }); return; }
    if (card.action === 'focus') { showTerminal(card.id, card.projectId); return; }
    // Resume / start again in the pane's own folder (the daemon looks it up by the pane id).
    void startPane(card.badge === 'sh' || card.badge === 'unknown' ? 'shell' : card.badge, card.projectId, { resume: card.action === 'resume', fromPane: card.id });
  };
  const ago = (at: number): string => {
    const min = Math.max(0, Math.round((Date.now() - at) / 60_000));
    return min < 1 ? t('just now') : min < 60 ? t('{n} min ago', { n: min }) : min < 48 * 60 ? t('{n} h ago', { n: Math.round(min / 60) }) : t('{n} days ago', { n: Math.round(min / 1440) });
  };
  continueRef.current = continueCard;
  const cardButton = (card: ContinueCard) => (card.action === 'focus' ? t('Open') : card.action === 'resume' ? t('Resume') : card.action === 'restart' ? t('Start again') : t('Open'));
  const renderCard = (card: ContinueCard, index?: number) => (
    <li key={`${card.kind}-${card.id}`} data-elanous-continue-card={card.id} data-continue-action={card.action} data-continue-needs-you={card.needsYou ? 'true' : undefined}
      className={`flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm ${card.needsYou ? 'border-amber-500 bg-amber-500/10' : 'border-border'}`}>
      {index !== undefined && index < 9 && <kbd className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground" data-elanous-continue-key>{index + 1}</kbd>}
      {card.needsYou && <span className="shrink-0 text-xs font-semibold text-amber-700 dark:text-amber-400">{t('Needs you')}</span>}
      <span className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground" data-elanous-body-badge={card.badge}>{card.badge === 'chat' ? t('chat') : card.badge}</span>
      <span className="shrink-0 text-xs font-medium">{card.projectName === 'No project' ? t('No project') : card.projectName}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground" title={card.line}>{card.line || ' '}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{card.at ? ago(card.at) : ''}</span>
      {/* An ended pane whose CLI is not known offers nothing (no guess dressed up as «continue»). */}
      {card.badge !== 'unknown' && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => continueCard(card)}>{cardButton(card)}</Button>}
    </li>
  );

  const projectName = (pane: OverviewPane) => projectForFolder(pane.cwd, projects)?.name ?? t('No project');

  return (
    <div data-elanous-overview>
    <PageFrame width="wide" title={t('Overview')}
      lead={<span data-elanous-overview-summary>
        {panes.length === 0 ? t('No terminal panes are open.')
          : `${panes.length === 1 ? t('1 pane') : t('{count} panes', { count: panes.length })} · ${t('{count} running', { count: running })} · ${strip.length === 1 ? t('1 needs you') : t('{count} need you', { count: strip.length })}`}
      </span>}
      actions={(
        <div className="relative" ref={chooserHolderRef}>
        <Button type="button" variant="outline" onClick={() => openChooser(null)} data-elanous-new-pane>
          {t('New pane')}
        </Button>
        {/* DESKTOP-AGENT-DROPDOWN — the chooser hangs right under «New pane» (no dimmed modal); a click outside closes it. */}
        {chooser && (
            <div role="dialog" aria-label={t('New pane')} tabIndex={-1} ref={chooserRef}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { setChooser(null); return; }
                if (e.metaKey || e.ctrlKey || e.altKey || pickBlocked || (e.target as HTMLElement | null)?.tagName === 'SELECT') return;
                // Enter on a focused launcher button presses that button; Enter on the dialog itself = the recommended one.
                if (e.key === 'Enter' && e.target !== e.currentTarget) return;
                const id = pickerChoiceForKey(supply, e.key);
                if (id) { e.preventDefault(); void newPane(id); }
              }}
              className="absolute right-0 top-full z-50 mt-1 w-[28rem] max-w-[90vw] rounded-lg border border-border bg-background p-3 shadow-xl outline-none" data-elanous-new-pane-dialog>
              <div className="mb-3 flex items-center gap-2">
                <h2 className="text-sm font-semibold">{t('New pane')}</h2>
                <select aria-label={t('Project')} value={chooser.projectId ?? ''} onChange={(e) => setChooser({ projectId: e.target.value || null })} className="ml-auto h-8 rounded-lg border border-input bg-card px-2 text-xs">
                  <option value="">{t('No project (home folder)')}</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <PickerSupplyHint items={supply} onPick={(id) => void newPane(id)} busy={pickBlocked} />
              {launcherStatus === 'loading' && <p className="mt-2 text-[11px] text-muted-foreground" data-elanous-picker-checking>{t('Checking which agents are installed…')}</p>}
              {launcherStatus === 'failed' && <p className="mt-2 text-[11px] text-amber-600" data-elanous-picker-unchecked>{t('Could not check which agents are installed — only Shell can open. Close and open this chooser to try again.')}</p>}
              <p className="mt-3 text-[11px] text-muted-foreground">{t('The pane starts in the project\'s folder. Any folder works — git is not needed. Press a number to pick, Enter for the recommended one.')}</p>
            </div>
        )}
        </div>
      )}>
      <form data-elanous-ask onSubmit={(e) => { e.preventDefault(); void submitAsk(); }} className="flex items-center gap-2 rounded-lg border border-border bg-card p-2">
        <input value={ask} onChange={(e) => setAsk(e.target.value)} autoFocus aria-label={t('What do you want to do?')} placeholder={t('What do you want to do?')}
          className="min-w-0 flex-1 bg-transparent px-2 py-1.5 text-base outline-none" />
        <select aria-label={t('Project')} value={askProjectId ?? ''} onChange={(e) => setAskProject(e.target.value || null)} className="h-8 max-w-36 rounded-lg border border-input bg-card px-2 text-xs" data-elanous-ask-project>
          <option value="">{t('No project')}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select aria-label={t('Agent')} value={askLauncher} onChange={(e) => setAskLauncher(e.target.value)} className="h-8 rounded-lg border border-input bg-card px-2 text-xs">
          {/* Elanous (a chat) and the CLIs that take a first prompt — the line always reaches the agent picked; one not installed is shown, not offered. */}
          {DESKTOP_OVERVIEW.picker.launchers.filter((l) => l.id === 'eln' || l.promptArg).map((l) => {
            const ready = askReady.get(l.id);
            const missing = ready?.installed === false && l.id !== DESKTOP_OVERVIEW.firstScreen.askDefault;
            return <option key={l.id} value={l.id} disabled={missing}>{l.label}{missing ? ` — ${t('not installed')}` : ready?.signedIn === false ? ` — ${t('sign in first')}` : ''}</option>;
          })}
        </select>
        <Button type="submit" disabled={!ask.trim() || busy || !!goalDraft}>{t('Start')}</Button>
      </form>
      <p className="-mt-4 flex flex-wrap gap-x-3 px-1 text-[11px] text-muted-foreground" data-elanous-first-screen-keys>
        <span><kbd className="rounded border border-border px-1 font-mono">⏎</kbd> {t('Start')}</span>
        <span><kbd className="rounded border border-border px-1 font-mono">1</kbd>–<kbd className="rounded border border-border px-1 font-mono">9</kbd> {t('open a card')}</span>
        <span><kbd className="rounded border border-border px-1 font-mono">{keys('⌘T')}</kbd> {t('new terminal')}</span>
      </p>
      {workbenchHint && (
        <p role="note" data-elanous-workbench-hint className="-mt-4 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{t(WORKBENCH_HINT)}</span>
          <button type="button" onClick={() => setWorkbenchHint(false)} aria-label={t('Dismiss the hint')} className="shrink-0 rounded px-1.5 hover:bg-muted">{t('Got it')}</button>
        </p>
      )}
      {goalDraft && (
        <GoalDraftCard goal={goalDraft.text} draft={goalDraft.draft.doneWhen} deliverable={goalDraft.draft.deliverable} projectId={goalDraft.projectId}
          projects={projects} desktop={shell.desktop} busy={busy} error={goalError}
          onAccept={(accepted) => void acceptGoal(goalDraft, accepted)} onChat={() => { setGoalDraft(null); toChat(goalDraft.text, goalDraft.projectId); }} />
      )}
      {/* COPILOT-ABSORB ④ — the Practice goals (demo-PRACTICE-SIMPLE-TRACKS · 01-04 practice) live here now, not on a Copilot page. */}
      <PracticeRow client={client} projects={projects} desktop={shell.desktop} busy={busy} onStarted={(run, name) => void openProjectChat(run, name)} />
      {/* DESKTOP-NEW-PROJECT (§5g) — a project in one step: open a folder, or type a name and Elanous makes the folder. */}
      <div className="flex items-center gap-2" data-elanous-first-screen-new-project={projects.length === 0 ? 'no-project-yet' : 'has-projects'}>
        <NewProjectButton desktop={shell.desktop} variant="inline" />
        {projects.length === 0 && <span className="text-xs text-muted-foreground">{t('No project yet — a project keeps its chats, files and agents together.')}</span>}
      </div>
      <section aria-label={t('Needs you')} data-elanous-needs-you-strip={strip.length}>
        {strip.length > 0 && <h2 className="mb-2 text-sm font-semibold">{t('Needs you')} ({strip.length})</h2>}
        {strip.length === 0 ? <p className="text-sm text-muted-foreground">{t('Nothing needs you.')}</p> : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {strip.map((pane) => (
              <li key={pane.terminalId} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-elanous-strip-item={pane.terminalId} data-pane-state={pane.state} data-pane-source={pane.source}>
                <Dot state={pane.state} />
                <span className="font-medium">{projectName(pane)}</span>
                <span className="text-xs text-muted-foreground">{pane.runtime === 'eln' ? 'Elanous' : t('Terminal')} {shortId(pane.terminalId)}</span>
                <span className="text-xs">{t(PANE_STATE_LABEL[pane.state])}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={pane.reason}>{pane.reason}</span>
                {pane.state === 'needs-approval' && pane.runtime === 'eln' && <>
                  <Button type="button" variant="outline" size="sm" onClick={() => void send(pane, { kind: 'approve' })} data-elanous-strip-approve>{t('Approve')}</Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => void send(pane, { kind: 'deny' })} data-elanous-strip-deny>{t('Deny')}</Button>
                </>}
                {(pane.state !== 'needs-approval' || pane.runtime !== 'eln') && (
                  <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); void send(pane, { kind: 'reply', text: replies[pane.terminalId] ?? '' }); }}>
                    <input aria-label={t('Reply to {name}', { name: `${projectName(pane)} ${shortId(pane.terminalId)}` })} value={replies[pane.terminalId] ?? ''}
                      onChange={(e) => setReplies((r) => ({ ...r, [pane.terminalId]: e.target.value }))}
                      placeholder={t('Type a reply…')} className="h-7 w-48 rounded-lg border border-input bg-card px-2 text-xs" data-elanous-strip-reply />
                    <Button type="submit" variant="outline" size="sm">{t('Send')}</Button>
                  </form>
                )}
                <button type="button" onClick={() => openPane(pane)} className="rounded px-2 py-0.5 text-xs text-link hover:underline">{t('Open')}</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label={t('Continue where you left off')} data-elanous-continue={cards.length} data-elanous-continue-older={older.length}>
        <h2 className="mb-2 text-sm font-semibold">{t('Continue where you left off')}</h2>
        {cards.length === 0 ? <p className="text-sm text-muted-foreground">{t('Nothing recent. Type above to start.')}</p> : <ul className="flex flex-col gap-1.5">{cards.map((card, i) => renderCard(card, i))}</ul>}
        {older.length > 0 && (
          <button type="button" onClick={() => setShowOlder((v) => !v)} className="mt-2 text-xs text-muted-foreground hover:underline" data-elanous-show-older>
            {showOlder ? t('Hide older') : t('Show {count} older', { count: older.length })}
          </button>
        )}
        {showOlder && <ul className="mt-1.5 flex flex-col gap-1.5 opacity-80">{older.map((card) => renderCard(card))}</ul>}
      </section>
      {error && <p role="status" className="text-sm text-destructive">{t(error)}</p>}
      {notice && <p role="status" className="text-sm text-muted-foreground" data-elanous-overview-notice>{notice}</p>}


      <button type="button" onClick={() => setShowAll((v) => !v)} className="self-start text-xs text-muted-foreground hover:underline" data-elanous-show-all>
        {showAll ? t('Hide all panes and chats') : `${t('All panes and chats by project')} (${panes.length} · ${chats.length})`}
      </button>
      {showAll && <div data-elanous-slot="select" className="flex flex-col gap-5">
        {terminalIds.length > 0 && (
          <button type="button" data-elanous-promote onClick={() => void promote()} disabled={promoting}
            className="self-start rounded border border-border px-3 py-1 text-sm hover:bg-muted">
            {promoting ? t('Promoting…') : `${t('Promote')} (${terminalIds.length})`}
          </button>
        )}
        {body?.handoffs?.ok === false && <p role="status" className="text-xs text-muted-foreground">{t('Pane handoffs could not be loaded.')}</p>}
        {groups.length === 0 && <p className="text-sm text-muted-foreground">{t('Open a folder as a project, then start a pane or a chat in it.')}</p>}
        {groups.map((group) => (
          <section key={group.project?.id ?? 'none'} aria-label={group.label} data-elanous-overview-group={group.project?.id ?? 'none'}>
            <div className="mb-2 flex items-center gap-2">
              {group.top && <Dot state={group.top} />}
              <h2 className="text-sm font-semibold">{group.label}</h2>
              <span className="text-xs text-muted-foreground">{group.panes.length === 1 ? t('1 pane') : t('{count} panes', { count: group.panes.length })} · {group.chats.length === 1 ? t('1 chat') : t('{count} chats', { count: group.chats.length })}</span>
              <button type="button" data-elanous-new-pane-here onClick={() => openChooser(group.project?.id ?? null)} className="ml-auto rounded border border-border px-2 py-0.5 text-xs hover:bg-muted">{t('New pane here')}</button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {group.panes.map((pane) => (
                <article key={pane.terminalId} data-elanous-overview-tile={pane.terminalId} data-pane-state={pane.state} data-pane-source={pane.source}
                  className="flex min-h-36 flex-col rounded-lg border border-border bg-card">
                  <button type="button" onClick={() => openPane(pane)} className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-left text-xs hover:bg-muted">
                    <Dot state={pane.state} />
                    <span className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground" data-elanous-body-badge={pane.runtime ?? 'sh'}>{pane.runtime ?? 'term'}</span>
                    <span className="font-medium">{t(PANE_STATE_LABEL[pane.state])}</span>
                    <span className="ml-auto text-muted-foreground" title={pane.source === 'events' ? t('Reported by Elanous') : t('Read from the screen')}>{pane.source === 'events' ? t('reported') : t('from the screen')}</span>
                  </button>
                  <code className="break-all px-3 pt-1 text-[11px] text-muted-foreground">{pane.terminalId}</code>
                  <label className="flex items-center gap-2 px-3 py-1 text-xs">
                    <input type="checkbox" aria-label={`Select pane ${pane.terminalId}`} data-elanous-select-pane={pane.terminalId}
                      checked={selectedPanes.includes(pane.terminalId)} disabled={promoting}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setSelectedPanes((ids) => checked ? [...ids, pane.terminalId] : ids.filter((id) => id !== pane.terminalId));
                      }} />
                    {t('Select')}
                  </label>
                  <pre className="flex-1 overflow-hidden whitespace-pre-wrap break-all px-3 py-2 font-mono text-[11px] leading-4 text-muted-foreground">{pane.tail.join('\n') || ' '}</pre>
                  {pane.children.length > 0 && (
                    <ul className="border-t border-border px-3 py-1 text-[11px]" data-elanous-pane-children={pane.children.length}>
                      {pane.children.map((child) => <li key={child.id} className="truncate">↳ {child.label} <span className="text-muted-foreground">· {child.state}</span></li>)}
                    </ul>
                  )}
                  <PaneHandoff handoff={inbox.get(pane.terminalId)} />
                  <div data-elanous-slot="receipt" hidden />
                </article>
              ))}
              {group.chats.map((chat) => (
                <button key={chat.id} type="button" onClick={() => openChat(chat)} data-elanous-overview-chat={chat.id}
                  className="flex min-h-20 flex-col items-start gap-1 rounded-lg border border-dashed border-border p-3 text-left text-sm hover:bg-muted">
                  <span className="text-[11px] text-muted-foreground">{t('Chat')}</span>
                  <span className="line-clamp-2">{chat.title}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>}

      <section aria-label={t('Elans')} data-elanous-overview-elans={(body?.elans.items.length ?? 0) + organs.length} >
        <h2 className="mb-2 text-sm font-semibold">{t('Elans')}</h2>
        {promotionError && <p role="alert">{promotionError}</p>}
        {!promoting && membershipUnconfirmed && <p role="alert" className="text-sm">{t('Organ membership could not be confirmed.')} <button type="button" className="text-link underline" onClick={() => void load()}>{t('Refresh Elans')}</button></p>}
        {!body ? null : error || !body.elans.ok
          ? <p role="alert" className="text-sm text-muted-foreground">{t('Elans could not be loaded.')}</p>
          : body.elans.items.length === 0 && organs.length === 0
          ? <p className="text-sm text-muted-foreground">{t('No Elans are working right now.')}</p>
          : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {organs.map((organ) => (
                <article key={organ.id} data-elanous-promoted-organ={organ.id} className="rounded-lg border border-border bg-card p-4 text-sm">
                  <h3 className="font-medium">{organ.title}</h3>
                  <p className="text-xs text-muted-foreground">{organ.captain} · {t('{count} members', { count: organ.terminalIds.length })}</p>
                  <ul aria-label={t('Organ members')}>
                    {organ.terminalIds.map((id) => <li key={id} data-elanous-organ-member={id} className="font-mono text-xs">{id}</li>)}
                  </ul>
                </article>
              ))}
              {body.elans.items.map((elan) => (
                <article key={elan.id} className="rounded-lg border border-border bg-card p-4 text-sm" data-elanous-overview-elan={elan.id}>
                  <div className="flex items-center gap-2"><Dot state="running" /><span className="truncate font-medium">{elan.title}</span></div>
                  <p className="mt-1 text-xs text-muted-foreground">{elan.steps === 1 ? t('1 organ') : t('{count} organs', { count: elan.steps })}</p>
                </article>
              ))}
            </div>
          )}
      </section>

      <OverviewUtilities daemonUp={body !== null} />
    </PageFrame>
    </div>
  );
}
