// els CLI argument rules (pure, tested without a process): defaults for `new`, and the «options go before --» hint.

import { userShell, type ShellAdapterDeps } from '../platform/default-shell.js';
import { basename } from 'node:path';

export interface NewArgs {
  readonly ws?: string | undefined;
  readonly cwd?: string | undefined;
  readonly title?: string | undefined;
  readonly command: readonly string[];
  /** `--raw`: the command is exactly what follows `--` (no «option after --» check). */
  readonly raw?: boolean | undefined;
}

const OPTION_WORDS = ['--ws', '--cwd', '--title'];

/**
 * If an els option sits right after the command name (`els new -- sh --cwd /x`), it was meant for els: say where it
 * belongs. Only the word after the command is looked at, and `--raw` turns the check off, so a real command that takes
 * the same flag (`els new --raw -- bun --cwd /x run dev`) still runs.
 */
export function misplacedOptionHint(args: NewArgs): string | undefined {
  if (args.raw) return undefined;
  const given: Record<string, string | undefined> = { '--ws': args.ws, '--cwd': args.cwd, '--title': args.title };
  const word = args.command[1];
  if (word === undefined) return undefined;
  const flag = OPTION_WORDS.find((option) => word === option || word.startsWith(`${option}=`));
  return flag && given[flag] === undefined
    ? `els new: ${flag} must come before -- (everything after -- is the command to run): els new ${flag} <value> -- ${args.command[0]} …  (the command really takes ${flag}? add --raw)`
    : undefined;
}

export function newShellCommand(deps: ShellAdapterDeps = {}): string[] {
  if ((deps.platform ?? process.platform) === 'win32') {
    const shell = userShell(deps);
    return [shell.path, ...shell.args];
  }
  return [(deps.env ?? process.env).SHELL?.trim() || '/bin/sh'];
}

export function sideShellCommand(deps: ShellAdapterDeps = {}): string[] {
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') return newShellCommand(deps);
  return [(deps.env ?? process.env).SHELL?.trim() || (platform === 'darwin' ? '/bin/zsh' : '/bin/sh')];
}

export function popupShellCommand(deps: ShellAdapterDeps = {}): string[] {
  return newShellCommand(deps);
}

/** No command → the user's shell · no --cwd → the current folder · no --ws → the folder's name. */
export function withNewDefaults(args: NewArgs, env: Record<string, string | undefined>, pwd: string, deps: ShellAdapterDeps = {}): { ws: string; cwd: string; command: string[]; title?: string } {
  const cwd = args.cwd?.trim() || pwd;
  const command = args.command.length > 0 ? [...args.command] : newShellCommand({ ...deps, env });
  const ws = args.ws?.trim() || basename(cwd) || 'els';
  return { ws, cwd, command, ...(args.title ? { title: args.title } : {}) };
}
