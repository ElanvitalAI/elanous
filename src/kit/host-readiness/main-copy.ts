// SPOT-CHECK-ITEMS — how far a worker's own copy of main is behind.
// Work on a rented worker reads main from the mirror on that machine. Nothing brought the mirror up to date on a machine that got no
// checks: 12-24 03:55 five of them were 145 minutes and 174 merges behind, and the readiness check (72 hours) called them fresh.
import { execFile, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../resource-facts/defaults.js';
import type { SshPort } from './live.js';

/** Main as HQ knows it, newest first: each commit with the merges and the minutes between it and the tip. */
export interface MainLine { readonly tipEpoch: number; readonly at: ReadonlyMap<string, { merges: number; minutes: number }> }
export interface MainCopyPolicy { readonly refreshMin: number; readonly refreshMerges: number; readonly stopMin: number }

/** Pure: `git log --first-parent --format='%H %ct'` as a line. */
export function parseMainLine(log: string): MainLine | null {
  const rows = log.split('\n').map(l => /^([0-9a-f]{40}) (\d+)$/u.exec(l.trim())).flatMap(m => m ? [[m[1]!, Number(m[2])] as const] : []);
  if (!rows.length) return null;
  const tipEpoch = rows[0]![1];
  return { tipEpoch, at: new Map(rows.map(([sha, ct], i) => [sha, { merges: i, minutes: Math.max(0, Math.round((tipEpoch - ct) / 60)) }])) };
}

export const hqRepo = (): string => join(homedir(), ...DEFAULT_HQ_REPO_SEGMENTS);
export function liveMainLine(timeoutMs: number, repo = hqRepo()): MainLine | null {
  // One read for the whole sweep. A copy older than the oldest line here is judged by its own commit time.
  const r = spawnSync('git', ['-C', repo, 'log', '--first-parent', '--since=2.days', '--format=%H %ct', 'refs/remotes/origin/main'], { encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  return r.status === 0 ? parseMainLine(r.stdout) : null;
}

/** On the worker: the main its work reads. Only a machine whose git reads GitHub's address from a folder on its own disk has a copy that can
 *  fall behind; every other one asks GitHub when its work starts. */
export const mainCopyProbe = `m=$(git config --global --get-regexp '^url\\..*\\.insteadof$' 2>/dev/null | sed -n 's/^url\\.\\(\\/.*\\)\\.insteadof .*/\\1/p' | head -1); if [ -n "$m" ] && [ -d "$m" ]; then echo "main_sha=$(git --git-dir="$m" rev-parse -q --verify refs/heads/main 2>/dev/null)"; echo "main_epoch=$(git --git-dir="$m" show -s --format=%ct refs/heads/main 2>/dev/null)"; fi`;

/** Pure: how far behind. A commit HQ does not know is newer than HQ's own (0), or older than its list (by its commit time). null = no copy. */
export function behindMain(probe: Record<string, string>, line: MainLine | null | undefined): { merges: number; minutes: number } | null {
  if (!line || probe.main_sha === undefined) return null;
  const known = line.at.get(probe.main_sha);
  if (known) return known;
  const epoch = Number(probe.main_epoch);
  if (!probe.main_sha || !(epoch > 0)) return { merges: line.at.size, minutes: Infinity };
  const minutes = Math.round((line.tipEpoch - epoch) / 60);
  return minutes > 0 ? { merges: line.at.size, minutes } : { merges: 0, minutes: 0 };
}

export const mainCopyDue = (b: { merges: number; minutes: number } | null, p: MainCopyPolicy | undefined): boolean =>
  !!b && !!p && b.merges > 0 && (b.minutes > p.refreshMin || b.merges > p.refreshMerges);

/** HQ sends the commits the copy does not have (30 minutes of main: 36 merges, 250 KB, 12-24), then the copy's main moves forward, never back. */
export async function refreshMainCopy(host: string, ssh: SshPort, timeoutMs: number, repo = hqRepo(), at = (dir: string) => `${host}:${dir}`): Promise<boolean> {
  const { pushGateRefsAsync, resolveGateRemoteSettings, withoutGitRepositoryOverrides } = await import('../../self-implement/gate-remote.js');
  const { getUserConfig } = await import('../../user-config/read.js');
  const { mirror } = resolveGateRemoteSettings(getUserConfig().gateRemote);
  const sha = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/main^{commit}'], { encoding: 'utf8', timeout: timeoutMs }).stdout?.trim() ?? '';
  if (!/^[0-9a-f]{40}$/u.test(sha)) return false;
  const pushed = await pushGateRefsAsync({
    // Not the blocking call: other servers are being read meanwhile.
    local: (cmd, args, cwd, o) => new Promise(done => execFile(cmd, args, { cwd, env: withoutGitRepositoryOverrides(o.env), timeout: timeoutMs, encoding: 'utf8' },
      (error, stdout, stderr) => done({ rc: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }))),
    ssh: async (h, script) => { const r = await ssh(h, script, timeoutMs); return { rc: r.status, stdout: r.stdout, stderr: r.stderr }; },
  },
    { repo, host, mirror, pushTarget: at(mirror.replace(/^~\//u, '')), shas: [sha] });
  if (pushed.rc !== 0) return false;
  const dir = mirror.startsWith('~/') ? `"$HOME/${mirror.slice(2)}"` : `"${mirror}"`;
  const moved = await ssh(host, `g=${dir}; old=$(git --git-dir="$g" rev-parse -q --verify refs/heads/main) && git --git-dir="$g" merge-base --is-ancestor "$old" ${sha} && git --git-dir="$g" update-ref refs/heads/main ${sha} "$old"`, timeoutMs);
  return moved.status === 0;
}
