// DESKTOP-TERM-SPLIT — what a new terminal pane of the desktop window can run (codex · claude · agy · eln · a plain shell)
// and the pane numbers. The catalog lives in graphs/policies/desktop-terminal-launchers.yaml.
// No React, no Node: the daemon route (which commands are installed) and the PWA picker both call it.

import { parse } from 'yaml';
import panePolicy from '../../graphs/policies/desktop-terminal-panes.yaml';
import signInPolicy from '../../graphs/policies/desktop-terminal-sign-in.yaml';

export interface DesktopTerminalLauncher {
  readonly id: string;
  readonly label: string;
  /** Typed in the pane's new shell; '' = a plain shell. */
  readonly command: string;
  /** The picker's one-key shortcut. */
  readonly key: string;
  /** One line shown when the command is not found ('' for the shell). */
  readonly install: string;
  /** The same line for PowerShell, when the one above only runs in a Unix shell. */
  readonly installWindows?: string;
  readonly gatekeeperMessage?: string;
  /** DESKTOP-AGENT-DROPDOWN — the picture on the agent menu and the new pane's tiles (LAUNCHER_ICONS). */
  readonly icon: LauncherIconName;
}

/** The pictures a launcher can name (apps/pwa/src/components/terminal/LauncherIcon.tsx draws each). */
export const LAUNCHER_ICONS = ['sparkles', 'code', 'rocket', 'infinity', 'terminal'] as const;
export type LauncherIconName = (typeof LAUNCHER_ICONS)[number];

export interface DesktopTerminalLaunchers {
  readonly launchers: readonly DesktopTerminalLauncher[];
  readonly panes: {
    readonly minPanePx: number;
    readonly dividerPx: number;
    readonly maxPanes: number;
    readonly storageKey: string;
    readonly runningMs: number;
  };
  /** DESKTOP-SPLIT-AGENT-PICK — how long the daemon reuses one «signed in?» answer (detection runs `claude auth status`). */
  readonly signIn: { readonly cacheMs: number };
}

const fail = (field: string, why: string): never => {
  throw new Error(`desktop-terminal-launchers policy: ${field} ${why}`);
};
const record = (value: unknown, field: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(field, 'must be a mapping');
const text = (value: unknown, field: string): string =>
  typeof value === 'string' && value.trim() !== '' ? value : fail(field, 'must be a non-empty string');
const maybeText = (value: unknown, field: string): string =>
  value === undefined || value === null ? '' : typeof value === 'string' ? value : fail(field, 'must be a string');
const positive = (value: unknown, field: string): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fail(field, 'must be a positive whole number');
// Bun hands over parsed objects while webpack hands over YAML text.
const bundledPolicy = (raw: unknown): unknown => typeof raw === 'string' ? parse(raw) : raw;

/** A command is one word (a program on PATH) — never a shell line: it is typed into the person's shell as is. */
const COMMAND_RE = /^[A-Za-z0-9._-]+$/;

/** The policy as the bundler hands it over, already parsed (the PWA parses webpack's text first). */
export function parseDesktopTerminalLaunchers(raw: unknown): DesktopTerminalLaunchers {
  const doc = record(raw, 'document');
  if (doc.version !== 1) fail('version', 'must be 1');
  if (!Array.isArray(doc.launchers) || doc.launchers.length === 0) fail('launchers', 'must be a non-empty list');
  const ids = new Set<string>();
  const keys = new Set<string>();
  const launchers = (doc.launchers as unknown[]).map((item, index) => {
    const field = `launchers[${index}]`;
    const entry = record(item, field);
    const id = text(entry.id, `${field}.id`);
    if (!/^[a-z][a-z0-9-]*$/.test(id)) fail(`${field}.id`, 'must be lower-case letters, digits or -');
    if (ids.has(id)) fail('launchers', `repeats the id «${id}»`);
    ids.add(id);
    if (entry.body !== undefined && (entry.body !== 'agy' || id !== entry.body || entry.command !== undefined)) {
      fail(`${field}.body`, 'must be agy, match the launcher id, and replace command');
    }
    const command = maybeText(entry.body ?? entry.command, `${field}.command`).trim();
    if (command !== '' && !COMMAND_RE.test(command)) fail(`${field}.command`, 'must be one program name (letters, digits, . _ -)');
    const key = text(entry.key, `${field}.key`);
    if (key.length !== 1) fail(`${field}.key`, 'must be one character');
    if (keys.has(key)) fail('launchers', `repeats the key «${key}»`);
    keys.add(key);
    const install = maybeText(entry.install, `${field}.install`).trim();
    if (command !== '' && install === '') fail(`${field}.install`, 'must say how to install the command');
    const installWindows = maybeText(entry.install_windows ?? '', `${field}.install_windows`).trim();
    const gatekeeperMessage = entry.gatekeeper_message === undefined ? undefined : text(entry.gatekeeper_message, `${field}.gatekeeper_message`);
    const icon = entry.icon === undefined ? 'terminal' : entry.icon;
    if (!LAUNCHER_ICONS.includes(icon as LauncherIconName)) fail(`${field}.icon`, `must be one of ${LAUNCHER_ICONS.join(' · ')}`);
    return { id, label: text(entry.label, `${field}.label`), command, key, install, ...(installWindows ? { installWindows } : {}), ...(gatekeeperMessage ? { gatekeeperMessage } : {}), icon: icon as LauncherIconName };
  });
  if (!launchers.some((launcher) => launcher.command === '')) fail('launchers', 'must include a plain shell (command: \'\')');
  // Inline mappings remain supported for callers supplying their own v1 policy.
  const panes = record(doc.panes === 'desktop-terminal-panes.yaml'
    ? bundledPolicy(panePolicy) : doc.panes, 'panes');
  const signIn = record(doc.sign_in === 'desktop-terminal-sign-in.yaml'
    ? bundledPolicy(signInPolicy) : doc.sign_in, 'sign_in');
  return {
    launchers,
    panes: {
      minPanePx: positive(panes.min_pane_px, 'panes.min_pane_px'),
      dividerPx: positive(panes.divider_px, 'panes.divider_px'),
      maxPanes: positive(panes.max_panes, 'panes.max_panes'),
      storageKey: text(panes.storage_key, 'panes.storage_key'),
      runningMs: positive(panes.running_seconds, 'panes.running_seconds') * 1000,
    },
    signIn: { cacheMs: positive(signIn.cache_seconds, 'sign_in.cache_seconds') * 1000 },
  };
}

/** What the daemon answers for one launcher: found on the shell's PATH or not. */
export interface DesktopTerminalLauncherStatus extends DesktopTerminalLauncher {
  readonly installed: boolean;
  readonly resolvedPath?: string | null;
  readonly blockedReason?: string;
  /**
   * DESKTOP-SPLIT-AGENT-PICK (DESKTOP-SHELL-REDESIGN §4b «미설치/미로그인은 회색 + Fix»): signed in to its subscription —
   * true · false (the CLI says not signed in: the pane opens on its sign-in) · null/absent = not known or not applicable.
   */
  readonly signedIn?: boolean | null;
}

export const DESKTOP_TERMINAL_LAUNCHERS_PATH = '/v1/desktop/terminal-launchers';

/** The agy pane cannot type a command until the daemon has resolved its executable path. */
export const AGY_LAUNCHER_CHECKING_MESSAGE = 'Checking Antigravity before opening the terminal…';
export const AGY_LAUNCHER_CHECK_FAILED_MESSAGE = 'Could not check Antigravity. Try again.';

/** `undefined` is the in-flight state; `null` is a completed answer that found no executable. */
export function isAgyLauncherPending(status: Pick<DesktopTerminalLauncherStatus, 'id' | 'resolvedPath'> | undefined): boolean {
  return status?.id === 'agy' && status.resolvedPath === undefined;
}

/** GET — the desktop panes' shells (`split-…` terminals) the daemon holds: alive and last output time. */
export const DESKTOP_TERMINAL_STATUS_PATH = '/v1/desktop/terminal-status';

export interface DesktopTerminalLiveness {
  readonly terminalId: string;
  readonly alive: boolean;
  /** epoch ms of the last PTY output */
  readonly lastOutputAt: number;
}

/** The sign-in facts the daemon's provider detection gives (src/llm/provider-detect.ts DetectedProvider, the fields read). */
export interface LauncherSignInFact {
  readonly provider: string;
  readonly available: boolean;
  readonly agent?: { readonly loggedIn: boolean | null };
}

/**
 * Launcher id → signed in, from provider detection: claude = Claude Code's own `auth status` · agy = Antigravity's answer
 * (null today: no status command) · codex = a ChatGPT/Codex sign-in found (absent = not known, never «signed out» — an API
 * key or a sign-in elsewhere still works). eln and the shell sign nothing in.
 */
export function launcherSignIn(facts: readonly LauncherSignInFact[]): Readonly<Record<string, boolean | null>> {
  const by = (provider: string) => facts.find((fact) => fact.provider === provider);
  const claude = by('claude-code');
  const agy = by('antigravity');
  return {
    claude: claude?.agent ? claude.agent.loggedIn : null,
    agy: agy?.agent ? agy.agent.loggedIn : null,
    codex: by('openai-codex')?.available === true ? true : null,
  };
}

/** The picker's line for a launcher that cannot open yet: not installed → the install line · signed out → how to sign in. */
export function launcherFixLine(status: DesktopTerminalLauncherStatus): string | null {
  if (status.blockedReason) return status.blockedReason;
  if (!status.installed) return status.install ? `Not installed — ${status.install}` : 'Not installed';
  if (status.signedIn === false) return `Not signed in — opens on ${status.label}'s sign-in`;
  return null;
}

/** Each launcher with its found/not-found answer; the plain shell is always there. `windows` = the daemon runs on Windows itself. */
export function launcherStatuses(
  policy: DesktopTerminalLaunchers,
  found: (command: string) => boolean,
  signIn: Readonly<Record<string, boolean | null>> = {},
  windows = false,
): DesktopTerminalLauncherStatus[] {
  return policy.launchers.map((launcher) => {
    const installed = launcher.command === '' || found(launcher.command);
    const signedIn = installed ? signIn[launcher.id] ?? null : null;
    return { ...launcher, ...(windows && launcher.installWindows ? { install: launcher.installWindows } : {}), installed, signedIn };
  });
}
