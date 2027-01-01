// DESKTOP-TERM-SPLIT — GET /v1/desktop/terminal-launchers: which of the desktop terminal pane's launchers (codex · claude ·
// agy · eln · shell — graphs/policies/desktop-terminal-launchers.yaml) are on the PATH a pane's shell gets (the captured
// login-shell environment the PTY starts with, src/preview/terminal.ts). The picker greys out the rest with their install line.
// Antigravity availability includes the shared startup probe.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { agyBinPolicy } from '../../acp/agy-bin-policy.js';
import { resolveAgyBinPath, type ResolveAcpBinPathOpts } from '../../acp/client.js';
import { debug } from '../../debug/log.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { getCapturedEnv } from '../../shell-env-bootstrap.js';
import { installPrefixOf } from '../../version/stale-install.js';
import {
  launcherStatuses,
  parseDesktopTerminalLaunchers,
  type DesktopTerminalLauncherStatus,
  type DesktopTerminalLaunchers,
} from '../../maturity/desktop-terminal-launchers.js';
import type { SshHost } from '../../maturity/ssh-launchers.js';

export { DESKTOP_TERMINAL_LAUNCHERS_PATH, DESKTOP_TERMINAL_STATUS_PATH } from '../../maturity/desktop-terminal-launchers.js';

export const DESKTOP_TERMINAL_LAUNCHERS_POLICY = fileURLToPath(new URL('../../../graphs/policies/desktop-terminal-launchers.yaml', import.meta.url));

export function loadDesktopTerminalLaunchers(path = DESKTOP_TERMINAL_LAUNCHERS_POLICY): DesktopTerminalLaunchers {
  return parseDesktopTerminalLaunchers(parseYaml(readFileSync(path, 'utf8')));
}

export async function resolveDesktopAgy(
  options: ResolveAcpBinPathOpts = { env: getCapturedEnv() },
): Promise<{ resolvedPath: string | null; gatekeeperHeld: boolean }> {
  try {
    const { candidates, timeoutMs } = agyBinPolicy();
    const result = await resolveAgyBinPath(
      { id: 'agy', command: 'agy', extraBinCandidates: [...candidates] },
      { ...options, configuredPath: null, installRoots: [],
        homedir: options.homedir ?? options.env?.HOME },
      timeoutMs,
      (detail) => debug.log('desktop.launcher.agy', 'probe', { detail }),
    );
    // Control characters would be interpreted as keystrokes by the terminal.
    const resolvedPath = result.ok && !/[\x00-\x1f\x7f-\x9f]/.test(result.path) ? result.path : null;
    return { resolvedPath, gatekeeperHeld: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'AGY_GATEKEEPER_HELD') throw error;
    return { resolvedPath: null, gatekeeperHeld: true };
  }
}

/** The elanous command beside this very service, by its full path: a person who has only the app need not have it on the shell's PATH.
 *  null = a checkout, or Windows, where els has no screen. */
export function ownElanous(root: string = runtimeRoot.shipped(), platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): string | null {
  const prefix = platform === 'win32' ? undefined : installPrefixOf(root), path = prefix && join(prefix, 'bin', 'elanous');
  // Control characters would be interpreted as keystrokes by the terminal.
  return path && !/[\x00-\x1f\x7f-\x9f]/.test(path) && exists(path) ? path : null;
}

export interface DesktopTerminalLaunchersDeps {
  readonly authorize: (req: Request) => boolean;
  readonly policy: () => DesktopTerminalLaunchers;
  /** The full path of `command` on the pane shell's PATH, or null. */
  readonly which: (command: string) => string | null;
  /** The system the pane's shell runs on (default: this daemon's own). */
  readonly platform?: NodeJS.Platform;
  readonly agyOptions?: ResolveAcpBinPathOpts;
  /** default: ownElanous. */
  readonly elanous?: () => string | null;
  /** DESKTOP-SPLIT-AGENT-PICK — launcher id → signed in (launcherSignIn). Absent or failing = not known (null). */
  readonly signIn?: () => Promise<Readonly<Record<string, boolean | null>>>;
  /** SSH-TERMINAL-ONE-PRESS — the computers a terminal can open on (names only). Absent or failing = none. */
  readonly sshHosts?: () => Promise<readonly SshHost[]>;
}

export interface DesktopTerminalLaunchersBody {
  readonly launchers: DesktopTerminalLauncherStatus[];
  readonly sshHosts: readonly SshHost[];
}

export async function handleDesktopTerminalLaunchers(req: Request, deps: DesktopTerminalLaunchersDeps): Promise<Response> {
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  let policy: DesktopTerminalLaunchers;
  try { policy = deps.policy(); } catch (error) {
    return Response.json({ error: 'policy-unreadable', reason: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
  const asked = Promise.resolve().then(() => deps.sshHosts?.() ?? []).catch((error: unknown) => {
    debug.log('desktop.ssh-hosts', 'unread', { reason: String(error).slice(0, 200) });
    return [] as readonly SshHost[];
  });
  let signIn: Readonly<Record<string, boolean | null>> = {};
  try { signIn = (await deps.signIn?.()) ?? {}; } catch { signIn = {}; }
  let agy: Awaited<ReturnType<typeof resolveDesktopAgy>> | undefined;
  try {
    if (policy.launchers.some((launcher) => launcher.id === 'agy')) agy = await resolveDesktopAgy(deps.agyOptions);
  } catch (error) {
    debug.log('desktop.launcher.agy', 'resolution-failed', { reason: String(error) });
  }
  const launchers = launcherStatuses(policy, (command) => command === 'agy' ? !!agy?.resolvedPath : deps.which(command) !== null, signIn, (deps.platform ?? process.platform) === 'win32')
    .map((launcher) => launcher.id === 'agy' ? {
      ...launcher,
      resolvedPath: agy?.resolvedPath ?? null,
      ...(agy?.gatekeeperHeld && launcher.gatekeeperMessage ? { blockedReason: launcher.gatekeeperMessage } : {}),
    } : launcher.id === 'eln' ? { ...launcher, resolvedPath: (deps.elanous ?? ownElanous)() } : launcher);
  const body: DesktopTerminalLaunchersBody = { launchers, sshHosts: await asked };
  return Response.json(body, { headers: { 'cache-control': 'no-store' } });
}

// Existing consumers can continue using the original route module.
export { handleDesktopTerminalStatus, type DesktopTerminalStatusDeps } from './desktop-terminal-status-route.js';
