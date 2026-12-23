import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolvePowerShell } from '../platform/win-powershell-child.cjs';
import { terminateTree, type TerminateTreeResult } from '../shell-primitive/terminate-tree.js';

export interface ChildHarnessProcessOps {
  platform: NodeJS.Platform;
  spawn: typeof spawn;
  runtime: typeof resolvePowerShell;
}
const live: ChildHarnessProcessOps = { platform: process.platform, spawn, runtime: resolvePowerShell };
const jobs = new WeakSet<ChildProcess>();

/** The production fleet start door; a portable simulation replaces only OS operations. */
export function startChildHarnessProcess(
  argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>, ops = live,
): ChildProcess {
  if (!argv[0] || argv.some(arg => arg.includes('\0')) || cwd.includes('\0')) {
    throw new Error('child-harness requires a nonempty executable and NUL-free paths/arguments');
  }
  if (ops.platform !== 'win32') return ops.spawn(argv[0], argv.slice(1), {
    cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env } as NodeJS.ProcessEnv,
  });
  // Disallow system PS7/5.1 fallback: only a runtime with a matching private marker counts.
  const runtime = ops.runtime(env, { probe: () => null });
  if (!runtime.version) throw new Error('child-harness requires the private PS7 runtime; run doctor onboarding');
  const child = ops.spawn(runtime.file, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', fileURLToPath(new URL('../platform/child-harness-job.ps1', import.meta.url))], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...env, ...(env.TMPDIR ? { TEMP: env.TMPDIR, TMP: env.TMPDIR } : {}) } as NodeJS.ProcessEnv,
  });
  jobs.add(child);
  // No command interpolation or Windows command-line size limit for the request.
  // Early supervisor failure can close stdin before delivery; its error/close is the driver's verdict.
  child.stdin!.on('error', () => {});
  child.stdin!.end(JSON.stringify({ argv, cwd }));
  return child;
}

export async function stopChildHarnessProcess(child: ChildProcess, graceMs?: number): Promise<TerminateTreeResult> {
  if (jobs.has(child)) {
    // Kill the Job owner by handle, not a PID snapshot (which misses reparented descendants).
    // The shared termination door keeps signal handling in one place; the driver awaits close.
    return terminateTree({ kill: child.kill.bind(child) }, { group: false, platform: 'win32', firstSignal: 'SIGKILL' });
  }
  return terminateTree(child, { group: true, descendants: true, pidFallback: true, ...(graceMs !== undefined ? { graceMs } : {}) });
}
