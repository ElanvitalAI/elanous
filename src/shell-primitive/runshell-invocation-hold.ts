import { basename } from 'node:path';
import { buildMacOsProfile, resolveBwrapPath } from './sandbox.js';
import { handFileGuard } from './hand-files.js';
import { relaxHold, type RelaxHold } from './relax-hold.js';

const BWRAP_PREFIX = (cwd: string): readonly string[] => [
  '--ro-bind', '/', '/', '--bind', cwd, cwd, '--tmpfs', '/tmp',
  '--proc', '/proc', '--dev', '/dev', '--die-with-parent', '--new-session',
];

function bwrapInnerIndex(args: readonly string[], cwd: string): number | null {
  const prefix = BWRAP_PREFIX(cwd);
  if (!prefix.every((value, i) => args[i] === value)) return null;
  const index = args[prefix.length] === '--unshare-net' ? prefix.length + 1 : prefix.length;
  return typeof args[index] === 'string' && args[index]!.length > 0 ? index : null;
}

/** The command behind the guard of the person's stop, only in the exact form applySandbox gives it. */
function behindHandGuard(command: string, args: readonly string[]): readonly string[] | null {
  if (!['sandbox-exec', 'bwrap'].includes(basename(command))) return null;
  const guard = handFileGuard(process.platform, resolveBwrapPath), all = [command, ...args];
  return guard.length && all.length > guard.length && guard.every((word, at) => all[at] === word) ? all.slice(guard.length) : null;
}

/** Locate the executable in the exact wrapper forms emitted by applySandbox. */
export function originalExecutable(command: string, args: readonly string[], cwd: string): string | undefined {
  const inner = behindHandGuard(command, args);
  if (inner) return originalExecutable(inner[0]!, inner.slice(1), cwd);
  if (basename(command) === 'sandbox-exec') {
    if (command !== '/usr/bin/sandbox-exec') return undefined;
    return args[0] === '-p' && typeof args[1] === 'string' ? args[2] : undefined;
  }
  if (basename(command) === 'bwrap') {
    const index = bwrapInnerIndex(args, cwd);
    return index === null ? undefined : args[index];
  }
  return command;
}

/** The inner argv behind the exact sandbox wrappers emitted by applySandbox; null for any other wrapper form. */
export function unwrapSandboxArgv(command: string, args: readonly string[], cwd: string): readonly string[] | null {
  const inner = behindHandGuard(command, args);
  if (inner) return unwrapSandboxArgv(inner[0]!, inner.slice(1), cwd);
  if (basename(command) === 'sandbox-exec') {
    if (command !== '/usr/bin/sandbox-exec') return null;
    if (args[0] !== '-p' || !args[2] || !(['off', 'inherit'] as const).some(network =>
      args[1] === buildMacOsProfile({ cwd, network }))) return null;
    return args.slice(2);
  }
  if (basename(command) === 'bwrap') {
    if (command !== '/usr/bin/bwrap' && command !== '/usr/local/bin/bwrap') return null;
    const index = bwrapInnerIndex(args, cwd);
    return index === null ? null : args.slice(index);
  }
  return [command, ...args];
}

/** Classify the actual invocation; unrecognized sandbox wrappers remain unknown and gated. */
export function runShellInvocationHold(command: string, args: readonly string[], cwd: string): RelaxHold | null {
  const argv = unwrapSandboxArgv(command, args, cwd);
  return argv?.[0] ? relaxHold(argv, cwd) : { class: 'empty', reason: 'unrecognized or empty sandbox invocation' };
}
