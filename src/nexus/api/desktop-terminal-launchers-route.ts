// DESKTOP-TERM-SPLIT — GET /v1/desktop/terminal-launchers: which of the desktop terminal pane's launchers (codex · claude ·
// agy · eln · shell — graphs/policies/desktop-terminal-launchers.yaml) are on the PATH a pane's shell gets (the captured
// login-shell environment the PTY starts with, src/preview/terminal.ts). The picker greys out the rest with their install line.
// Read-only: nothing is installed or run here.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  launcherStatuses,
  parseDesktopTerminalLaunchers,
  type DesktopTerminalLauncherStatus,
  type DesktopTerminalLaunchers,
  type DesktopTerminalLiveness,
} from '../../maturity/desktop-terminal-launchers.js';

export { DESKTOP_TERMINAL_LAUNCHERS_PATH, DESKTOP_TERMINAL_STATUS_PATH } from '../../maturity/desktop-terminal-launchers.js';

export const DESKTOP_TERMINAL_LAUNCHERS_POLICY = fileURLToPath(new URL('../../../graphs/policies/desktop-terminal-launchers.yaml', import.meta.url));

export function loadDesktopTerminalLaunchers(path = DESKTOP_TERMINAL_LAUNCHERS_POLICY): DesktopTerminalLaunchers {
  return parseDesktopTerminalLaunchers(parseYaml(readFileSync(path, 'utf8')));
}

export interface DesktopTerminalLaunchersDeps {
  readonly authorize: (req: Request) => boolean;
  readonly policy: () => DesktopTerminalLaunchers;
  /** The full path of `command` on the pane shell's PATH, or null. */
  readonly which: (command: string) => string | null;
  /** DESKTOP-SPLIT-AGENT-PICK — launcher id → signed in (launcherSignIn). Absent or failing = not known (null). */
  readonly signIn?: () => Promise<Readonly<Record<string, boolean | null>>>;
}

export interface DesktopTerminalLaunchersBody {
  readonly launchers: DesktopTerminalLauncherStatus[];
}

export async function handleDesktopTerminalLaunchers(req: Request, deps: DesktopTerminalLaunchersDeps): Promise<Response> {
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  let policy: DesktopTerminalLaunchers;
  try { policy = deps.policy(); } catch (error) {
    return Response.json({ error: 'policy-unreadable', reason: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
  let signIn: Readonly<Record<string, boolean | null>> = {};
  try { signIn = (await deps.signIn?.()) ?? {}; } catch { signIn = {}; }
  const body: DesktopTerminalLaunchersBody = { launchers: launcherStatuses(policy, (command) => deps.which(command) !== null, signIn) };
  return Response.json(body, { headers: { 'cache-control': 'no-store' } });
}

/** The desktop panes' shells only: their ids are `split-…` (pane-split-state newSplitTerminalId). */
const PANE_TERMINAL_RE = /^split-[\w.-]{1,120}$/;

export interface DesktopTerminalStatusDeps {
  readonly authorize: (req: Request) => boolean;
  readonly list: () => ReadonlyArray<{ terminalId: string; isAlive: boolean; lastOutputAt: number }>;
}

/** GET /v1/desktop/terminal-status — read-only: which pane shells the daemon holds, alive, and when they last printed. */
export async function handleDesktopTerminalStatus(req: Request, deps: DesktopTerminalStatusDeps): Promise<Response> {
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const seen = new Set<string>();
  const terminals: DesktopTerminalLiveness[] = [];
  for (const entry of deps.list()) {
    if (!PANE_TERMINAL_RE.test(entry.terminalId) || seen.has(entry.terminalId)) continue;
    seen.add(entry.terminalId);
    terminals.push({ terminalId: entry.terminalId, alive: entry.isAlive, lastOutputAt: entry.lastOutputAt });
  }
  return Response.json({ terminals }, { headers: { 'cache-control': 'no-store' } });
}
