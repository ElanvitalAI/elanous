// TERMINAL-TEAM — the line that starts a member's program in its new terminal. It is typed into the person's own shell, so the
// program is the person's, with the person's login and settings. Nothing here loosens a permission: Claude Code gets one narrow
// right (read the orders of this team), and a stricter rule of the person still wins.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ENV_TURN_REPORT } from '../tui/turn-report.js';
import type { TeamFolder } from './letters.js';
import { claudePath, windowsEnvLine, windowsHookCommand, windowsNotify, windowsProgram, windowsWord } from './windows.js';

export type TeamAgent = 'codex' | 'claude' | 'eln';
export const TEAM_AGENTS: readonly TeamAgent[] = ['codex', 'claude', 'eln'];
/** eln takes no first message when it starts: its first order is typed through the guarded door like every later one. */
export const takesFirstOrder = (agent: TeamAgent): boolean => agent !== 'eln';

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** The person's own `notify` of Codex: ours takes its place for this terminal and calls it afterwards. */
export function personNotify(file = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml')): string[] {
  try {
    const value = existsSync(file) ? (Bun.TOML.parse(readFileSync(file, 'utf8')) as { notify?: unknown }).notify : undefined;
    return Array.isArray(value) && value.every((one) => typeof one === 'string') ? value as string[] : [];
  } catch { return []; }
}

/** The settings of one Claude Code member: report five moments, read the orders. */
export function claudeSettings(folder: TeamFolder, member: string): Record<string, unknown> {
  const command = folder.windows ? windowsHookCommand(folder.hook, folder.reports(member)) : `/bin/sh ${quoted(folder.hook)} ${quoted(folder.reports(member))}`;
  const hooks = Object.fromEntries(['UserPromptSubmit', 'Stop', 'StopFailure', 'PermissionRequest', 'SessionEnd']
    .map((moment) => [moment, [{ hooks: [{ type: 'command', command, timeout: 10 }] }]])); // not-policy: seconds for one small file
  return { hooks, permissions: { allow: [`Read(/${folder.windows ? claudePath(folder.orders) : folder.orders}/**)`] } };
}

/** The line that is typed into a member's terminal for each order. */
export const orderLine = (file: string): string => `Read ${file} and do what it says.`;

export function startLine(agent: TeamAgent, member: string, folder: TeamFolder, first: string, notify: readonly string[] = agent === 'codex' ? personNotify() : [],
  /** Windows only: `codex.cmd` or `codex.exe`. */ program?: string): string {
  const name = folder.windows ? program ?? windowsProgram(agent) : agent;
  const word = (one: string): string => (folder.windows ? windowsWord(name, one) : quoted(one));
  if (agent === 'eln') return folder.windows ? windowsEnvLine(ENV_TURN_REPORT, folder.reports(member), name) : `${ENV_TURN_REPORT}=${quoted(folder.reports(member))} eln`;
  if (agent === 'claude') {
    const file = join(folder.root, `claude-${member}.json`);
    writeFileSync(file, JSON.stringify(claudeSettings(folder, member)), { mode: 0o600 });
    return `${name} --settings ${word(file)} ${word(first)}`;
  }
  if (folder.windows) return `${name} -c check_for_update_on_startup=false -c ${word(windowsNotify(folder.hook, folder.reports(member), notify))} ${word(first)}`;
  // A list of plain strings is written the same way in JSON and in TOML. Without the update check no «Update now?» stands between
  // the member and its first order.
  const words = JSON.stringify(['/bin/sh', folder.hook, folder.reports(member), ...(notify.length ? ['--then', ...notify] : [])]);
  return `codex -c check_for_update_on_startup=false -c ${quoted(`notify=${words}`)} ${quoted(first)}`;
}
