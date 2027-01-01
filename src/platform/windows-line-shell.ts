// TERMINAL-TOOL-OPENS-THE-PANES-SHELL — on Windows a command line of the AI's terminal opens in the shell that a terminal pane opens: Git Bash when it is
// here, PowerShell only when it is missing. S: without Git the terminal tool only failed. C: a line opened in PowerShell but read as a bash line would let a
// change pass that the PowerShell tool asks about. Q: which shell opens, and who reads the line? A: one choice for panes, tool, tool text and question
// (windowsTerminalShell); a line that PowerShell runs needs a yes to exactly this line, as in the PowerShell tool, and never the «always» of the terminal.
// 세 얼굴: 관측 = `pty.spawn resolved-argv` and `pty.shell line-shell` / 판단 근거 = windowsTerminalShell / 인계 = the question, or one line why it was not run.
import { spawnSync } from 'node:child_process';
import { isShellLine, shellArgsFor, userShell, windowsTerminalShell, type ShellAdapterDeps, type ShellKind, type UserShell } from './default-shell.js';
import { readUserConfig } from '../nexus/config/user-config.js';

export interface LineShell { readonly path: string; readonly kind: ShellKind }

let gitCore: string | undefined;
/** Asked for each tool list: where Git is does not move while we run, and a Git that is new is looked for again. */
const gitExecPath = (): string | undefined => {
  if (gitCore) return gitCore;
  const asked = spawnSync('git', ['--exec-path'], { encoding: 'utf8', timeout: 5000, windowsHide: true }); // not-policy: as resolvePosixShell
  return gitCore = asked.status === 0 ? asked.stdout.trim() || undefined : undefined;
};

/** The shell for one line on this Windows computer. `named` = the shell the caller wants; one that is not there is refused, never replaced. */
export function windowsLineShell(named?: string, deps: ShellAdapterDeps = {}): LineShell {
  const lookup = { gitExecPath, ...deps, quiet: true };
  const known = (shell: UserShell | undefined): LineShell | null => (shell && shell.kind !== 'other' ? { path: shell.path, kind: shell.kind } : null);
  if (named !== undefined) {
    const shell = windowsTerminalShell({ ...lookup, shellPath: named });
    const found = shell?.path === named ? known(shell) : null;
    if (!found) throw new Error(`Shell not found or not supported: ${named}. Leave «shell» out, or give the full path of bash.exe, powershell.exe or pwsh.exe.`);
    return found;
  }
  const env = deps.env ?? process.env, set = { ...lookup, shellPath: deps.shellPath ?? readUserConfig().global.shellPath };
  // A shell of the person's that takes no line from us (nu, cmd) keeps its panes; the line goes where it would go without that setting.
  const found = known(windowsTerminalShell(set)) ?? known(windowsTerminalShell({ ...lookup, shellPath: undefined, env: { ...env, SHELL: undefined } })) ?? known(userShell({ ...lookup, shellPath: undefined }));
  if (!found) throw new Error('needs-user-shell');
  return found;
}

export const isPowerShell = (kind: ShellKind): boolean => kind === 'powershell' || kind === 'pwsh';
export const lineShellArgs = (shell: LineShell, line: string): string[] => shellArgsFor(shell.kind, line);

/** The line that PowerShell would run for this call of the terminal tool on this computer; null when no PowerShell opens for it. */
export function terminalPowerShellLine(toolName: string, args: Readonly<Record<string, unknown>>, platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'win32' || toolName.replace(/^functions\./u, '') !== 'PtyShellStart' || typeof args.cmd !== 'string' || args.sshHost !== undefined) return null;
  if (!isShellLine(args.cmd, Array.isArray(args.args) ? args.args.length : 0)) return null;
  try { return isPowerShell(windowsLineShell(typeof args.shell === 'string' ? args.shell : undefined).kind) ? args.cmd : null; }
  catch { return null; } // the tool itself says that there is no such shell, and runs nothing
}

const NAMES: Partial<Record<ShellKind, string>> = { bash: 'Git Bash', powershell: 'Windows PowerShell', pwsh: 'PowerShell 7' };
/** What the tool tells the AI about its lines on this computer. */
export function lineShellWords(): string {
  try {
    const { kind } = windowsLineShell();
    return `On this Windows computer such a line opens in ${NAMES[kind] ?? kind}${isPowerShell(kind) ? ' (no Git Bash is here): write PowerShell, not sh. The person is asked about each such line' : ': write sh'}.`;
  } catch { return 'On this Windows computer no shell for such a line was found: give a program and its args.'; }
}
