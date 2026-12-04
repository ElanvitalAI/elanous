// DESKTOP-TERM-SPLIT — what a new terminal pane of the desktop window can run (codex · claude · agy · eln · a plain shell)
// and the pane numbers. The lists live in graphs/policies/desktop-terminal-launchers.yaml; this file only checks their shape.
// No React, no Node: the daemon route (which commands are installed) and the PWA picker both call it.

export interface DesktopTerminalLauncher {
  readonly id: string;
  readonly label: string;
  /** Typed in the pane's new shell; '' = a plain shell. */
  readonly command: string;
  /** The picker's one-key shortcut. */
  readonly key: string;
  /** One line shown when the command is not found ('' for the shell). */
  readonly install: string;
}

export interface DesktopTerminalLaunchers {
  readonly launchers: readonly DesktopTerminalLauncher[];
  readonly panes: {
    readonly minPanePx: number;
    readonly dividerPx: number;
    readonly maxPanes: number;
    readonly storageKey: string;
    readonly runningMs: number;
  };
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
    const command = maybeText(entry.command, `${field}.command`).trim();
    if (command !== '' && !COMMAND_RE.test(command)) fail(`${field}.command`, 'must be one program name (letters, digits, . _ -)');
    const key = text(entry.key, `${field}.key`);
    if (key.length !== 1) fail(`${field}.key`, 'must be one character');
    if (keys.has(key)) fail('launchers', `repeats the key «${key}»`);
    keys.add(key);
    const install = maybeText(entry.install, `${field}.install`).trim();
    if (command !== '' && install === '') fail(`${field}.install`, 'must say how to install the command');
    return { id, label: text(entry.label, `${field}.label`), command, key, install };
  });
  if (!launchers.some((launcher) => launcher.command === '')) fail('launchers', 'must include a plain shell (command: \'\')');
  const panes = record(doc.panes, 'panes');
  return {
    launchers,
    panes: {
      minPanePx: positive(panes.min_pane_px, 'panes.min_pane_px'),
      dividerPx: positive(panes.divider_px, 'panes.divider_px'),
      maxPanes: positive(panes.max_panes, 'panes.max_panes'),
      storageKey: text(panes.storage_key, 'panes.storage_key'),
      runningMs: positive(panes.running_seconds, 'panes.running_seconds') * 1000,
    },
  };
}

/** What the daemon answers for one launcher: found on the shell's PATH or not. */
export interface DesktopTerminalLauncherStatus extends DesktopTerminalLauncher {
  readonly installed: boolean;
}

export const DESKTOP_TERMINAL_LAUNCHERS_PATH = '/v1/desktop/terminal-launchers';
/** GET — the desktop panes' shells (`split-…` terminals) the daemon holds: alive and last output time. */
export const DESKTOP_TERMINAL_STATUS_PATH = '/v1/desktop/terminal-status';

export interface DesktopTerminalLiveness {
  readonly terminalId: string;
  readonly alive: boolean;
  /** epoch ms of the last PTY output */
  readonly lastOutputAt: number;
}

/** Each launcher with its found/not-found answer; the plain shell is always there. */
export function launcherStatuses(policy: DesktopTerminalLaunchers, found: (command: string) => boolean): DesktopTerminalLauncherStatus[] {
  return policy.launchers.map((launcher) => ({ ...launcher, installed: launcher.command === '' || found(launcher.command) }));
}
