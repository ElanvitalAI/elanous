// DESKTOP-OVERVIEW-GRID — the live side of /v1/desktop/overview: the desktop's terminal panes as the daemon holds them
// (src/web-terminal/preview-tap-registry.ts — the same shells the desktop's center split and the terminal page attach to).
// Reads on request only; a new pane is a normal web-terminal shell (`split-…` id), so the chat page's split adopts it when the
// person opens it (acp/server.ts terminal/spawn adopts a live shell by id).

import { randomInt } from 'node:crypto';
import { homedir } from 'node:os';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { DesktopPaneSource } from '../nexus/api/desktop-overview-route.js';
import { loadDesktopOverviewPolicy } from '../nexus/api/desktop-overview-route.js';
import { desktopPaneEventEnv, ensureDesktopPaneEventHost } from './pane-events-host.js';
import { listAllPreviewTerminals } from '../web-terminal/preview-tap-registry.js';
import { ENV_DESKTOP_TERMINAL } from '../onboarding/desktop-terminal.js';

/**
 * The environment a desktop pane's shell starts with: the desktop marker (DESKTOP-ELN-NO-SETUP — an `eln` here goes straight
 * to its chat screen) and the pane-event wire when its host can listen.
 */
export function desktopPaneSpawnEnv(terminalId: string): Record<string, string> {
  let events: Record<string, string> | null = null;
  try {
    const socket = ensureDesktopPaneEventHost(effectiveInstanceRoot(), loadDesktopOverviewPolicy().panes.childrenKept,
      () => listAllPreviewTerminals().filter((entry) => entry.isAlive).map((entry) => entry.terminalId));
    events = desktopPaneEventEnv(terminalId, socket);
  } catch { events = null; }
  return withDesktopMarker(events);
}

/** A desktop pane's env: its event wire (when any) plus the desktop marker. Pure. */
export function withDesktopMarker(events: Record<string, string> | null): Record<string, string> {
  return { ...(events ?? {}), [ENV_DESKTOP_TERMINAL]: '1' };
}

export async function listDesktopPanes(): Promise<DesktopPaneSource[]> {
  const { findPreviewTerminalsById } = await import('../web-terminal/preview-tap-registry.js');
  return listAllPreviewTerminals().map((entry) => {
    const pt = findPreviewTerminalsById(entry.terminalId).find((m) => m.pt.isAlive)?.pt ?? findPreviewTerminalsById(entry.terminalId)[0]?.pt;
    let lines: string[] | undefined;
    try { lines = pt ? pt.renderForLLM().split('\n') : undefined; } catch { lines = undefined; }
    return { terminalId: entry.terminalId, cwd: pt?.cwd ?? null, alive: entry.isAlive, lastOutputAt: entry.lastOutputAt, lines };
  });
}

export async function writeDesktopPane(terminalId: string, bytes: string): Promise<boolean> {
  const { findPreviewTerminalsById } = await import('../web-terminal/preview-tap-registry.js');
  const pt = findPreviewTerminalsById(terminalId).find((m) => m.pt.isAlive)?.pt;
  if (!pt) return false;
  return pt.write(bytes);
}

/** The id form of the desktop's own panes (apps/pwa/src/components/terminal/pane-split-state.ts newSplitTerminalId). */
export function newDesktopPaneId(now = Date.now()): string {
  return `split-${now.toString(36)}${randomInt(36 ** 4).toString(36).padStart(4, '0')}`;
}

/** The session the Overview's own panes are registered under until the chat page attaches. */
const OVERVIEW_SESSION = 'desktop-overview';

export async function spawnDesktopPane(opts: { cwd: string; command: string }): Promise<string> {
  const { PreviewTerminal } = await import('../preview/terminal.js');
  const { registerPreviewTerminalForWebTap, unregisterPreviewTerminalForWebTap } = await import('../web-terminal/preview-tap-registry.js');
  const terminalId = newDesktopPaneId();
  const env = desktopPaneSpawnEnv(terminalId);
  const pt: InstanceType<typeof PreviewTerminal> = new PreviewTerminal({
    cols: 120, rows: 32, cwd: opts.cwd, termName: 'xterm-256color', useRegistry: true,
    ...(env ? { env } : {}),
    onExit: () => { try { unregisterPreviewTerminalForWebTap(pt); } catch { /* best effort */ } },
  });
  pt.start();
  registerPreviewTerminalForWebTap(pt, OVERVIEW_SESSION, terminalId, { terminalOutput: async () => true });
  if (opts.command) pt.write(`${opts.command}\r`);
  return terminalId;
}

/** A pane without a project starts in the person's home folder. */
export const defaultPaneFolder = (): string => homedir();
