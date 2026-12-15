/**
 * The git seam for src/kit/smart-merge (SMART-MERGE · CEO 11-27): one synchronous runner bound to a working directory.
 * Lives under src/git-fs/ so the spawn-discipline ratchet (I-T4) sees every smart-merge git call go through the seam.
 */
import { tickTimeoutMs } from '../kit/tick-clock/index.js';
import { spawnSync } from 'node:child_process';
import { memoizeGit } from '../kit/hq-git-offload/index.js';

export interface GitOut { status: number | null; stdout: string; stderr: string; timedOut?: true }
/** A git runner bound to one directory. `input` = stdin · `env` = extra environment (merged over process.env). */
export type GitRun = (args: readonly string[], opts?: { input?: string; env?: Record<string, string>; timeoutMs?: number }) => GitOut;

/** True only for git's success status; caller retains responsibility for validation and error handling. */
export function isAncestor(git: (args: string[]) => { status: number | null }, ancestor: string, descendant: string): boolean {
  return git(['merge-base', '--is-ancestor', ancestor, descendant]).status === 0;
}

/** Identity for synthetic commits the smart-merge writes (merge / rebuild commits). */
export const SMART_MERGE_IDENTITY = ['-c', 'user.name=land-graph', '-c', 'user.email=land-graph@elanous.local'] as const;

// HQ-GIT-FETCH-OFFLOAD ②: a pure SHA-keyed read (no stdin · no env) rides the shared git-read cache (kit/hq-git-offload).
const memoRead = memoizeGit((cwd: string, args: readonly string[], timeoutMs: number) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs });
  return { status: r.status, stdout: r.stdout ?? '', stderr: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? `git timeout ${timeoutMs} · ${args.join(' ')}` : r.stderr ?? (r.error ? String(r.error) : ''), ...((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? { timedOut: true as const } : {}) };
});

export function gitAt(cwd: string, base: { timeoutMs?: number } = {}): GitRun {
  return (args, opts = {}) => {
    const timeoutMs = tickTimeoutMs(opts.timeoutMs ?? base.timeoutMs ?? 120_000);
    if (!timeoutMs) return { status: null, stdout: '', stderr: 'tick budget exhausted', timedOut: true };
    if (opts.input === undefined && !opts.env) return memoRead(cwd, args, timeoutMs);
    const r = spawnSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs,
      ...(opts.input !== undefined ? { input: opts.input } : {}),
      ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? `git timeout ${opts.timeoutMs ?? base.timeoutMs ?? 120_000} · ${args.join(' ')}` : r.stderr ?? (r.error ? String(r.error) : ''), ...((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? { timedOut: true as const } : {}) };
  };
}
