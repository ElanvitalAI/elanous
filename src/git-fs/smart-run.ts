/**
 * The git seam for src/kit/smart-merge (SMART-MERGE · CEO 11-27): one synchronous runner bound to a working directory.
 * Lives under src/git-fs/ so the spawn-discipline ratchet (I-T4) sees every smart-merge git call go through the seam.
 */
import { tickTimeoutMs } from '../kit/tick-clock/index.js';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findGitDir } from './locate.js';
import { fetchWithEnd } from './fetch-with-end.js';
import { commitRememberedHere, memoizeGit, rememberCommitHere } from '../kit/hq-git-offload/index.js';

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
const memoRead = memoizeGit((cwd: string, args: readonly string[], timeoutMs: number, look: boolean) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs, ...(look ? { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } } : {}) });
  return { status: r.status, stdout: r.stdout ?? '', stderr: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? `git timeout ${timeoutMs} · ${args.join(' ')}` : r.stderr ?? (r.error ? String(r.error) : ''), ...((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? { timedOut: true as const } : {}) };
});

/** MAIN-HEAD-WITHOUT-GIT: `rev-parse --verify origin/<branch>^{commit}` read from the ref's own file. The receipt check asks it once per pull
 *  request so that a verdict rests on main as it is now; on a loaded HQ each git start took 1.7 s, 114 of them made 200 s of one
 *  conductor round (12-23 14:35). The file is what git reads too, so nothing is older. null = ask git (packed, unusual or missing ref). */
function remoteHead(cwd: string, args: readonly string[]): string | null {
  const name = args.length === 3 && args[0] === 'rev-parse' && args[1] === '--verify' ? /^(origin\/[\w-]+)\^\{commit\}$/u.exec(args[2]!)?.[1] : undefined;
  const git = name ? findGitDir(cwd)?.commonGitDir : undefined;
  if (!git || ['heads', 'tags'].some(kind => existsSync(join(git, 'refs', kind, name!)))) return null;   // git takes a branch or tag of that name first
  try { return /^[0-9a-f]{40}\n?$/u.exec(readFileSync(join(git, 'refs', 'remotes', name!), 'utf8'))?.[0].trim() ?? null; } catch { return null; }
}

/** The commit of `cat-file -e <full sha>^{commit}` asked with no input and no environment but GIT_NO_LAZY_FETCH · null = another question. */
function hereQuestion(args: readonly string[], opts: { input?: string; env?: Record<string, string>; encoding?: string }): string | null {
  if (opts.input !== undefined || opts.encoding || !opts.env || Object.keys(opts.env).some(k => k !== 'GIT_NO_LAZY_FETCH')) return null;
  return args.length === 3 && args[0] === 'cat-file' && args[1] === '-e' ? /^([0-9a-f]{40})\^\{commit\}$/.exec(args[2]!)?.[1] ?? null : null;
}

/** `rev-parse` asked with «download nothing» and no other environment: a commit that is here is here in both, so the kept answers serve it too. */
const isLook = (args: readonly string[], env: Record<string, string>): boolean => args[0] === 'rev-parse' && env.GIT_NO_LAZY_FETCH === '1' && Object.keys(env).length === 1;

/** `endFetch`: a fetch over its time is ended with everything it started. */
export function gitAt(cwd: string, base: { timeoutMs?: number; endFetch?: boolean } = {}): GitRun {
  return (args, options = {}) => {
    const opts = options as typeof options & { encoding?: 'latin1' };
    const timeoutMs = tickTimeoutMs(opts.timeoutMs ?? base.timeoutMs ?? 120_000);
    if (!timeoutMs) return { status: null, stdout: '', stderr: 'tick budget exhausted', timedOut: true };
    const ended = base.endFetch && opts.input === undefined ? fetchWithEnd(cwd, args, timeoutMs, opts.env ? { ...process.env, ...opts.env } : undefined) : null;
    if (ended) return ended;
    const head = opts.env ? null : remoteHead(cwd, args);
    if (head) return { status: 0, stdout: `${head}\n`, stderr: '' };
    const look = !!opts.env && isLook(args, opts.env);
    if (opts.input === undefined && (!opts.env || look) && !opts.encoding) return memoRead(cwd, args, timeoutMs, look);
    // JUDGE-GIT-FALLS-THROUGH-THE-STORE: `cat-file -e <sha>^{commit}` asked with «fetch nothing» (GIT_NO_LAZY_FETCH) was started anew every time, 39 times
    // a minute under one judge tick (HQ, 12-30). The environment does not change a «yes»: a commit remembered as here is here. A miss asks git as before.
    const here = hereQuestion(args, opts);
    if (here && commitRememberedHere(cwd, here)) return { status: 0, stdout: '', stderr: '' };
    const r = spawnSync('git', ['-C', cwd, ...args], {
      encoding: opts.encoding ?? 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs,
      ...(opts.input !== undefined ? { input: opts.input } : {}),
      ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
    });
    if (here && r.status === 0) rememberCommitHere(cwd, here);
    return { status: r.status, stdout: r.stdout ?? '', stderr: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? `git timeout ${opts.timeoutMs ?? base.timeoutMs ?? 120_000} · ${args.join(' ')}` : r.stderr ?? (r.error ? String(r.error) : ''), ...((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? { timedOut: true as const } : {}) };
  };
}
