// TERMINAL-HAND — which program holds a tile now: the machine is asked, not the screen and not the tile's name
// (a tile opened for Codex is a plain shell again once Codex has ended).
import { execFile } from 'node:child_process';
import { readlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readShellWork } from '../desktop-overview/live-panes.js';
import { detectRuntime, type RuntimeId } from '../agent-terminal/runtime-adapters/index.js';
import { readProcess, type ProcessRow } from '../instance/test-process-signal.js';

export type FrontProgram = RuntimeId | 'other' | 'unknown';

/** The program in front of this shell, from the system's own rows. A program of another user (`sudo`) tells no name: `other`. */
export function posixFront(shellPid: number, read: (pid: number) => ProcessRow | null = readProcess): FrontProgram {
  const shell = read(shellPid);
  if (!shell || shell.front <= 0) return 'unknown';
  if (shell.front === shell.group) return 'shell';
  const leader = read(shell.front);
  return leader ? detectRuntime({ cmdline: leader.args }) ?? 'other' : 'unknown';
}

/** `hint` = what the tile was opened for. Windows names no program in front, so there the hint speaks while a program runs; the
 *  box still has to read as that program's empty box before a letter is written. */
export async function frontProgram(shellPid: number, hint?: string): Promise<FrontProgram> {
  if (!(shellPid > 0)) return 'unknown';
  if (process.platform !== 'win32') return posixFront(shellPid);
  const work = await readShellWork([shellPid]);
  if (!work) return 'unknown';
  if (!work.running.has(shellPid)) return 'shell';
  return hint === 'codex' || hint === 'claude' || hint === 'eln' ? hint : 'other';
}

/** What a shell in front waits for, from the modes of its terminal. At its prompt a shell with a line editor takes the letters one by one; while
 *  a command of its own asks (`read`, a question in a start file) whole lines are on, and letters that are not shown are a password. Any
 *  other shell (`sh` on Linux) has whole lines on at its prompt too: there only a hidden question can be told. Pure. */
export function shellWaitsFor(shell: string, modes: string): 'line' | 'question' | 'not-known' {
  const on = new Set(modes.split(/[\s;]+/u));
  if (!on.has('icanon')) return on.has('-icanon') ? 'line' : 'not-known';
  if (on.has('-echo')) return 'question';
  return /(?:^|[/-])(?:zsh|bash|fish)$/u.test(shell) ? 'not-known' : 'line';
}

const answerOf = (file: string, args: readonly string[]): Promise<string> => new Promise((resolve) => {
  execFile(file, [...args], { encoding: 'utf8', timeout: 5_000, windowsHide: true }, (error, out) => resolve(error ? '' : out.trim())); // not-policy: a look at a terminal that takes longer is no look
});

/** The same on Windows, from «<mode> <shell>» of the reader. PowerShell takes letters one by one at its prompt and shows them through its line
 *  editor; `Read-Host` has whole lines on, a hidden question shows nothing. `cmd.exe` has whole lines on at its prompt too. Any other shell
 *  (WSL) sets its console once for everything inside it, so its console tells nothing: there it stays «line» as before. Pure. */
export function windowsShellWaitsFor(said: string): 'line' | 'question' | 'not-known' {
  const [, digits, shell] = /^(\d+) (\S.*)$/u.exec(said) ?? [];
  if (!digits || !shell) return 'not-known';
  const mode = Number(digits), lines = (mode & 2) !== 0, shown = (mode & 4) !== 0;
  if (/^(?:powershell|pwsh)\.exe$/iu.test(shell)) return !shown ? 'question' : lines ? 'not-known' : 'line';
  return /^cmd\.exe$/iu.test(shell) && !shown ? 'question' : 'line';
}

export async function shellWaits(shellPid: number): Promise<'line' | 'question' | 'not-known'> {
  if (process.platform === 'win32') return windowsShellWaitsFor(await answerOf(process.execPath, [fileURLToPath(new URL('./windows-keyboard.ts', import.meta.url)), String(shellPid)]));
  const mac = process.platform === 'darwin';
  const name = mac ? await answerOf('/bin/ps', ['-o', 'tty=', '-p', String(shellPid)]) : await readlink(`/proc/${shellPid}/fd/0`).catch(() => '');
  const device = mac ? `/dev/${name}` : name;
  if (!/^\/dev\/(?:tty|pts\/)\w+$/u.test(device)) return 'not-known';
  return shellWaitsFor(readProcess(shellPid)?.args[0] ?? '', await answerOf('stty', [mac ? '-f' : '-F', device, '-a']));
}
