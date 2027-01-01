import { useEffect, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { projectDesktopUrl, type DesktopSpace } from '@/lib/desktop-space';
import {
  layoutWithNewPane,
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
import { samePane } from '@/lib/desktop-work-embed';
import { DESKTOP_TERMINAL_LAUNCHERS_PATH, DESKTOP_TERMINAL_STATUS_PATH } from '../../../../../src/maturity/desktop-terminal-launchers';

interface ConversationTerminalOptions {
  client: DaemonClient;
  desktop: boolean;
  currentProject: string | null;
  desktopMode: DesktopSpace | undefined;
  onSelect: (() => void) | undefined;
  getStorage: () => Storage | null;
}

export function useConversationTerminals({
  client, desktop, currentProject, desktopMode, onSelect, getStorage,
}: ConversationTerminalOptions) {
  // Terminal sessions: the panes remembered per project on this device, with the daemon's liveness (re-read when the
  // terminal area changes them, and every running window while the list is on screen).
  const [paneTick, setPaneTick] = useState(0);
  const [liveness, setLiveness] = useState<ReadonlyMap<string, PaneLiveness> | null>(null);
  useEffect(() => {
    if (!desktop || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    let alive = true;
    const refresh = () => {
      setPaneTick((n) => n + 1);
      void client.fetchJson<{ terminals?: PaneLiveness[] }>(DESKTOP_TERMINAL_STATUS_PATH).then((body) => {
        if (alive && Array.isArray(body.terminals)) setLiveness(new Map(body.terminals.map((t) => [t.terminalId, t])));
      }).catch(() => {});
    };
    refresh();
    window.addEventListener(TERMINAL_PANES_CHANGED_EVENT, refresh);
    const timer = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') refresh(); }, terminalLaunchers().panes.runningMs);
    return () => { alive = false; clearInterval(timer); window.removeEventListener(TERMINAL_PANES_CHANGED_EVENT, refresh); };
  }, [client, desktop]);
  const terminalRowsFor = (projectId: string | null) => {
    void paneTick;
    const policy = terminalLaunchers();
    return projectTerminalRows(loadPaneLayout(getStorage(), policy, projectId), policy.launchers, liveness, Date.now(), policy.panes.runningMs);
  };
  /** Show a terminal pane: in place on its project's page, else remember it as focused + the area open and load that page. */
  const openTerminal = (projectId: string | null, paneId: string) => {
    if (projectId === currentProject) {
      window.dispatchEvent(new CustomEvent(TERMINAL_PANES_EVENT, { detail: { action: 'focus', paneId } }));
      onSelect?.();
      return;
    }
    const policy = terminalLaunchers();
    const storage = getStorage();
    const layout = loadPaneLayout(storage, policy, projectId);
    if (layout) savePaneLayout(storage, policy, projectId, setFocus(layout, paneId));
    // DESKTOP-CHAT-AS-CELL — the centre is cells now: ask that project's page to show this pane's PTY (its cell takes the focus).
    const terminalId = layout ? paneLeaves(layout.root).find((leaf) => leaf.id === paneId)?.terminalId ?? null : null;
    if (terminalId) requestOpenTerminal(storage, cellLayoutPolicy(), projectId, terminalId);
    onSelect?.();
    const url = new URL('/app/chat/', window.location.href);
    if (projectId) url.searchParams.set('project', projectId);
    window.location.assign(samePane(projectDesktopUrl(url, false, desktopMode === 'terminal' ? 'terminal' : null)));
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
    const storage = getStorage();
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
    window.location.assign(samePane(projectId ? `/app/chat/?project=${encodeURIComponent(projectId)}` : '/app/chat/'));
  };
  // DESKTOP-AGENT-DROPDOWN — the agent menu: the policy's launchers at once, the daemon's installed / signed-in answer after.
  const [agentMenu, setAgentMenu] = useState(false);
  const [agentLaunchers, setAgentLaunchers] = useState<DesktopTerminalLauncherStatus[]>(() => unknownLauncherStatuses(terminalLaunchers()));
  useEffect(() => {
    if (!agentMenu) return;
    let live = true;
    void client.fetchJson<{ launchers?: DesktopTerminalLauncherStatus[] }>(DESKTOP_TERMINAL_LAUNCHERS_PATH)
      .then((body) => { if (live && Array.isArray(body.launchers) && body.launchers.length > 0) setAgentLaunchers(body.launchers); })
      .catch(() => { /* the menu stays usable with the policy's list */ });
    return () => { live = false; };
  }, [agentMenu, client]);
  const lastAgent = (): string | null => { try { return getStorage()?.getItem(LAST_LAUNCHER_KEY) ?? null; } catch { return null; } };
  const pickAgent = (id: string) => {
    setAgentMenu(false);
    window.dispatchEvent(new CustomEvent(TERMINAL_PANES_EVENT, { detail: { action: 'new', launcher: id } }));
    onSelect?.();
  };
  return { terminalRowsFor, openTerminal, newTerminalIn, agentMenu, setAgentMenu, agentLaunchers, lastAgent, pickAgent };
}
