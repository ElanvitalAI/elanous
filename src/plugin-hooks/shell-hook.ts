// ── PX-3 P3: shell-command hook adapter ──
//
// Wraps an arbitrary shell command as a HookHandler. Input is piped in
// as JSON on stdin; stdout is parsed as JSON and becomes the hook's
// output. stderr is logged but does not affect the output. exit != 0
// surfaces as `{abort: {reason: 'exit N'}}` so the dispatcher stops
// the chain (same behaviour as an in-process hook returning abort).
//
// Security scope (DD-PX3-7):
//   • Only contributions from builtin / user-global plugins should
//     use shell hooks in this release — workspace plugins go through
//     a tighter trust-check pipeline (deferred to PX-6).
//   • Dispatcher runs the command via the script shell, passing stdin as
//     serialized JSON. The command author is responsible for quoting —
//     we do NOT rebuild the command string from user-supplied values.
//
// I/O contract:
//   stdin  : JSON(hook input)\n
//   stdout : JSON(hook output) — empty = {}
//   stderr : log only
//   exit 0 : OK
//   exit N : treated as abort('exit N')

import { debug } from '../debug/log.js';
import { terminateTree } from '../shell-primitive/terminate-tree.js';
import { win32 } from 'node:path';
import { loadShellProfilesPolicy, scriptShell, shellArgsFor, type ShellAdapterDeps } from '../platform/default-shell.js';
import { detectLocale } from '../expression/locale.js';
import { spawn } from 'node:child_process';
import {
  DEFAULT_TIMEOUT_MS,
  type HookHandler,
} from './types.js';
import type { HookEvent, HookEventMap } from './events.js';

const SHELL_MESSAGES = {
  en: { 'needs-sh': 'Git for Windows or bundled sh is required.' },
  ko: { 'needs-sh': 'Git for Windows 또는 내장 sh가 필요합니다.' },
} as const;

function needsShMessage(env: ShellAdapterDeps['env'] = process.env): string {
  const messages = SHELL_MESSAGES[detectLocale({ ...env, NODE_ENV: process.env.NODE_ENV }) === 'ko' ? 'ko' : 'en'];
  return `needs-sh: ${messages['needs-sh']}`;
}

// scriptShell returns argv but no kind. Match the policy executable (including Git Bash)
// so legacy CLI callers retain their PATH command while plugins use the resolved path.
export function scriptInvocation(command: string, deps: ShellAdapterDeps, legacy?: 'sh' | 'bash') {
  const shell = scriptShell(deps);
  if (!shell.found) return { ...shell, error: needsShMessage(deps.env) };
  const { profiles, gitBash } = loadShellProfilesPolicy();
  const name = win32.basename(shell.path).toLowerCase();
  const kind = name === gitBash.executable || name === profiles.bash.executable ? 'bash' : 'sh';
  const useLegacy = legacy && name === profiles.sh.executable;
  return {
    found: true as const,
    path: useLegacy ? profiles[legacy].executable : shell.path,
    args: shellArgsFor(useLegacy ? legacy : kind, command),
  };
}

export interface ShellHookOpts {
  id: string;
  event: HookEvent;
  priority: number;
  /** Shell command string — executed via the script shell. The author is
   *  responsible for any argument quoting. Parametrized inputs travel
   *  via stdin (JSON), not the command line, so injection surface is
   *  limited to the command itself as written in plugin.json. */
  command: string;
  timeoutMs?: number;
  matcher?: string | readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export function createShellHookHandler<E extends HookEvent>(opts: ShellHookOpts, deps: ShellAdapterDeps & { spawn?: typeof spawn } = {}): HookHandler<E> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    id: opts.id,
    event: opts.event as E,
    priority: opts.priority,
    timeoutMs,
    ...(opts.matcher ? { matcher: opts.matcher } : {}),
    async invoke(input, ctx): Promise<HookEventMap[E]['output']> {
      const { stdout, exitCode, error } = await runShell({
        command: opts.command,
        cwd: opts.cwd,
        env: opts.env,
        timeoutMs,
        abortSignal: ctx.abortSignal,
        stdin: JSON.stringify(input) + '\n',
        onStderr: (line) => ctx.logger.warn(`[shell-hook ${opts.id}] ${line}`),
      }, deps);
      if (exitCode !== 0) {
        return { abort: { reason: error ?? `exit ${exitCode}` } } as HookEventMap[E]['output'];
      }
      const trimmed = stdout.trim();
      if (!trimmed) return {} as HookEventMap[E]['output'];
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          ctx.logger.warn(`[shell-hook ${opts.id}] stdout not a JSON object — treating as {}`);
          return {} as HookEventMap[E]['output'];
        }
        return parsed as HookEventMap[E]['output'];
      } catch {
        ctx.logger.warn(`[shell-hook ${opts.id}] malformed JSON on stdout — treating as {}`);
        return {} as HookEventMap[E]['output'];
      }
    },
  };
}

// ── Process runner ──────────────────────────────────────────────────

interface RunShellOpts {
  command: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  abortSignal: AbortSignal;
  stdin: string;
  onStderr: (line: string) => void;
}

interface RunShellResult {
  stdout: string;
  exitCode: number;
  error?: string;
}

function runShell(opts: RunShellOpts, deps: ShellAdapterDeps & { spawn?: typeof spawn } = {}): Promise<RunShellResult> {
  return new Promise((resolve) => {
    const shell = scriptInvocation(opts.command, deps);
    if (!shell.found) {
      const { error } = shell;
      opts.onStderr(error);
      resolve({ stdout: '', exitCode: 127, error });
      return;
    }
    const child = (deps.spawn ?? spawn)(shell.path, shell.args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderrBuffer = '';
    let killed = false;
    let stdinError: string | undefined;
    const onAbort = () => {
      if (!killed) {
        killed = true;
        // ONE-KILL (WORKER-UNIFY §2-3) — the one tree kill; grace = process-terminate.yaml sites.plugin-hook.
        void terminateTree(child, { group: false, descendants: true, site: 'plugin-hook' }).then((outcome) => {
          if (outcome.errors.length > 0) {
            debug.log('plugin-hooks', 'hook-terminate-unconfirmed', { pid: child.pid ?? null, escalated: outcome.escalated, errors: outcome.errors.slice(0, 5) }, { level: 'warn' });
          }
        }, (error: unknown) => { debug.log('plugin-hooks', 'hook-terminate-failed', { pid: child.pid ?? null, error: String(error) }, { level: 'warn' }); });
      }
    };
    const timer = setTimeout(onAbort, opts.timeoutMs);
    opts.abortSignal.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk) => { stdout += String(chunk); });
    // A short-lived command can close its read end before end() finishes.
    // EPIPE says only that stdin was unread; stdout and exit status still
    // determine the hook result. Other pipe errors are real I/O failures.
    child.stdin?.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EPIPE') return;
      stdinError = `stdin error: ${err.message}`;
      opts.onStderr(stdinError);
    });
    child.stderr?.on('data', (chunk) => {
      stderrBuffer += String(chunk);
      let idx;
      while ((idx = stderrBuffer.indexOf('\n')) >= 0) {
        const line = stderrBuffer.slice(0, idx);
        stderrBuffer = stderrBuffer.slice(idx + 1);
        if (line.trim()) opts.onStderr(line);
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stderrBuffer.trim()) opts.onStderr(stderrBuffer.trim());
      // killed => treat as a non-zero exit so dispatcher abort.
      resolve({ stdout, exitCode: killed ? 124 : stdinError ? 127 : (code ?? 1), error: stdinError });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      opts.onStderr(`spawn error: ${err.message}`);
      resolve({ stdout, exitCode: 127 });
    });
    try { child.stdin?.end(opts.stdin); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPIPE') {
        stdinError = `stdin error: ${(err as Error).message}`;
        opts.onStderr(stdinError);
      }
    }
  });
}
