// TERMINAL-TEAM — how the members report and start on Windows, where there is no /bin/sh: the same report files, written by PowerShell.
// The lines are for Windows PowerShell, which every Windows has. Measured on a Windows 11 PC with the real Codex and Claude Code; no team is
// started there yet (`terminals_on` in the policy). The folder of a team lies in the person's own profile, closed to other users of the computer.
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { webtermShellArgs } from '../platform/default-shell.js';
import { psQuote } from '../platform/ps-quote.js';
import { legacyPowerShell } from '../platform/win-powershell-child.cjs';
import { getCapturedEnv } from '../shell-env-bootstrap.js';

/** The lines below are PowerShell, so a member's terminal is one, even where the person's own terminals open Git Bash or WSL. */
export function windowsTeamShell(): { readonly path: string; readonly args: readonly string[] } {
  const path = legacyPowerShell(process.env);
  return { path, args: webtermShellArgs(path, 'win32') };
}

/** Why the members could not report here, in words for the one who asked; null = they can. `policy` = what PowerShell answers in such a terminal. Pure. */
export function scriptsHeldBack(policy: string): string | null {
  if (/^(?:RemoteSigned|Unrestricted|Bypass)$/u.test(policy)) return null;
  if (policy !== 'Restricted' && policy !== 'AllSigned') return 'it could not be read whether Windows lets the programs of a team report; try again in a moment';
  return `the programs of a team could not report here: PowerShell on this computer runs ${policy === 'Restricted' ? 'no scripts' : 'only signed scripts'} (setting «${policy}»). The person or the company chose that, and Elanous does not change it. `
    + 'The person can allow their own scripts with `Set-ExecutionPolicy RemoteSigned -Scope CurrentUser` and ask again; a setting of the company can only be changed by its administrator';
}

/** Asked the way a member's terminal starts: with the same line before it. */
export const windowsScriptsHeldBack = (): Promise<string | null> => new Promise((resolve) => {
  const { path, args } = windowsTeamShell();
  execFile(path, ['-NoProfile', '-NonInteractive', '-Command', `${args.at(-1)}; Get-ExecutionPolicy`], { encoding: 'utf8', timeout: 30_000, windowsHide: true }, // not-policy: PowerShell itself needs seconds to start
    (error, out) => resolve(scriptsHeldBack(error ? '' : out.trim())));
});

/** hook.ps1 <folder of reports> [payload]: Codex gives the event as the last word, Claude Code on the input. One event = one file, put in
 *  its place in one step. `then.txt` in that folder is the person's own notify program, one word in each line: it is called with the same event. */
export const HOOK_PS1 = `# Elanous terminal team: keeps one report of a program as a file.
$ErrorActionPreference = 'Stop'
$dir = $args[0]
$file = Join-Path $dir ('{0}-{1}' -f [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(), $PID)
if ($args.Count -gt 1) {
  [IO.File]::WriteAllText($file + '.tmp', $args[$args.Count - 1])
} else {
  $out = [IO.File]::Create($file + '.tmp')
  try { [Console]::OpenStandardInput().CopyTo($out) } finally { $out.Dispose() }
}
[IO.File]::Move($file + '.tmp', $file + '.json')
$then = Join-Path $dir 'then.txt'
if ($args.Count -gt 1 -and (Test-Path -LiteralPath $then)) {
  $words = @([IO.File]::ReadAllLines($then)) + $args[$args.Count - 1]
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $words[0]
  $start.UseShellExecute = $false
  # A word goes to a program in double quotes; a quote in it, and the backslashes before one, get a backslash.
  $start.Arguments = @($words | Select-Object -Skip 1 | ForEach-Object { '"' + (($_ -replace '(\\\\*)"', '$1$1\\"') -replace '(\\\\+)$', '$1$1') + '"' }) -join ' '
  $run = [System.Diagnostics.Process]::Start($start)
  $run.WaitForExit()
  exit $run.ExitCode
}
`;

/** The hook is a file of ours on this computer. Our own terminal lets such files run unless the person or the company has chosen otherwise
 *  (shell-profiles.yaml), and its programs inherit that; nothing here goes round a choice. */
const RUN = ['powershell.exe', '-NoProfile', '-NonInteractive', '-File'] as const;

/** The setting of Codex. PowerShell 5 loses double quotes on the way to a program, so the list has none: TOML knows words in single quotes,
 *  and in three of them a word may hold one. */
export function windowsNotify(hook: string, reports: string, person: readonly string[]): string {
  if (person.some((word) => /[\r\n]/u.test(word))) throw new Error('The `notify` program in the settings of Codex has a word with a line break; it cannot be called from a team.');
  // ps1-encoding: not-ps1 a list of words that our hook reads as UTF-8
  if (person.length) writeFileSync(join(reports, 'then.txt'), person.join('\n'), { mode: 0o600 });
  return `notify=[${[...RUN, hook, reports].map((word) => (word.includes("'") ? `'''${word}'''` : `'${word}'`)).join(', ')}]`;
}

/** Claude Code hands this line to Git Bash or to PowerShell; forward slashes in double quotes read the same in both. */
export function windowsHookCommand(hook: string, reports: string): string {
  const path = (word: string): string => `"${word.replaceAll('\\', '/')}"`;
  if (/["“”„$`]/u.test(hook + reports)) throw new Error('The folder of Elanous has a sign in its name that a shell reads; Claude Code cannot report from there.');
  return `${RUN.join(' ')} ${path(hook)} ${path(reports)}`;
}

/** How a program is started by its name: npm puts a `.cmd` beside a script that PowerShell prefers and may refuse. */
export function windowsProgram(agent: string, env: Readonly<Record<string, string | undefined>> = getCapturedEnv()): string {
  const there = (file: string): boolean => Bun.which(file, { PATH: env.PATH ?? env.Path ?? '' }) !== null;
  return !there(`${agent}.exe`) && there(`${agent}.cmd`) ? `${agent}.cmd` : `${agent}.exe`;
}

/** One word for that program. cmd.exe reads the line of a `.cmd` once more: in double quotes `&`, `|`, `^` and brackets are plain signs, but
 *  PowerShell sets them only around a word with a blank. A name between two `%` is replaced even inside them, so it is refused. */
export function windowsWord(program: string, word: string): string {
  if (!program.endsWith('.cmd')) return psQuote(word);
  if (/%[^%\\]+%|"/u.test(word)) throw new Error('The folder of Elanous has a sign in its name that Windows replaces; the program cannot be started from there.');
  return psQuote(/\s/u.test(word) ? word : `"${word}"`);
}

/** Claude Code writes `C:\\Users\\kim` as `/c/Users/kim` in its rules. */
export const claudePath = (path: string): string => path.replace(/^([A-Za-z]):/u, (_, drive: string) => `/${drive.toLowerCase()}`).replaceAll('\\', '/');

/** A name for this one program: the shell forgets it when the program ends. */
export const windowsEnvLine = (name: string, value: string, program: string): string => `$env:${name}=${psQuote(value)}; ${program}; Remove-Item Env:${name}`;

/** The living programs as `ps` lists them on a Mac: a number and its words. */
export const WINDOWS_PROGRAMS = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }";
/** One row of that list as it would stand on a Mac: no quotes and no blanks in a path, slashes forward, no «.exe». */
export const plainRow = (row: string): string => row.replace(/"([^"]*)"/gu, (_, word: string) => word.replace(/\s/gu, '_')).replaceAll('\\', '/').replace(/^(\s*\d+\s+)(?:.*?\/)?(node|bun|codex|claude)\.exe(?=\s|$)/iu, '$1$2');
