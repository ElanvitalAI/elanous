/**
 * THE-REVIEWER-LOOKS-WITHOUT-A-DOWNLOAD: one fetch that ends in its time together with everything it started. `spawnSync`'s own timeout ends git
 * alone: `index-pack` and `rev-list` went on without a parent, one core each, on the server that reviews (12-31).
 */
import { spawnSync } from 'node:child_process';
import type { GitOut } from './smart-run.js';

/** TERM to the group, KILL when it is still there, and one more moment until this process stops waiting. */
const GRACE_SEC = 5; // not-policy: how long git may take to remove its half-written pack
/** `set -m` gives each its own group; it is off again before the wait, or bash writes «[1]- Exit 3» between git's words. */
const END = `set -m; "$@" & p=$!; (sleep "$FETCH_SEC"; kill -TERM -- "-$p"; sleep ${GRACE_SEC}; kill -KILL -- "-$p") >/dev/null 2>&1 & w=$!; set +m; wait "$p"; r=$?; kill -KILL -- "-$w" 2>/dev/null; exit "$r"`;

/** null = not a fetch, or no bash on this machine: the caller runs it as before. */
export function fetchWithEnd(cwd: string | undefined, args: readonly string[], timeoutMs: number, env?: NodeJS.ProcessEnv): GitOut | null {
  let i = 0; while (args[i] === '-C' || args[i] === '-c') i += 2;
  if (args[i] !== 'fetch' || process.platform === 'win32' || !Bun.which('bash')) return null;
  const from = Date.now();
  const r = spawnSync('bash', ['-c', END, 'fetch', 'git', ...(cwd ? ['-C', cwd] : []), ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs + 2 * GRACE_SEC * 1000,
    env: { ...(env ?? process.env), FETCH_SEC: String(timeoutMs / 1000) },
  });
  const late = r.status !== 0 && Date.now() - from >= timeoutMs;
  return { status: late ? null : r.status, stdout: r.stdout ?? '', stderr: late ? `git timeout ${timeoutMs} · ${args.join(' ')}` : r.stderr ?? '' };
}
