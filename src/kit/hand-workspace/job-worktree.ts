// One hand job, one worktree. A failed observation is never permission to remove it.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, realpathSync, statfsSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadRoomPolicy, roomClass } from '../../guardian/host-room.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { probeHost } from '../resource-facts/host-probe.js';
import { cwdInside, ignoredWork, listWorktrees, processCwds } from '../reap/worktree-reclaim.js';
import { ensureHandWorkspace, handRoot, type HandRootOpts } from './index.js';

const run = (cmd: string, args: string[], cwd: string) => spawnSync(cmd, args, { cwd, env: process.env, encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
const git = (cwd: string, ...args: string[]) => run('git', ['--no-optional-locks', '-C', cwd, ...args], cwd);
const output = (r: ReturnType<typeof run>) => r.status === 0 && !r.error ? r.stdout.trim() : null;
const refuse = (why: string) => ({ ok: false as const, why });
const review = 'For reading a pull request use git show or a review folder on a server.';

/** Snapshot current origin branch and PR heads once; unreadable output is never proof. */
export function githubTips(cwd: string): string[] | null {
  const text = output(git(cwd, 'ls-remote', 'origin', 'refs/heads/*', 'refs/pull/*/head'));
  if (text === null) return null;
  if (!text) return [];
  const tips: string[] = [];
  for (const line of text.split('\n')) {
    const match = /^([a-f0-9]{40}|[a-f0-9]{64})\t(refs\/heads\/.+|refs\/pull\/\d+\/head)$/u.exec(line);
    if (!match) return null;
    tips.push(match[1]!);
  }
  return [...new Set(tips)];
}

/** Only local objects are used. Tips missing here never prove anything; without a proof they make the answer unknown. */
export function githubContains(cwd: string, head: string, tips = githubTips(cwd)): boolean | null {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(head) || tips === null) return null;
  if (tips.includes(head)) return true;
  if (!tips.length) return false;
  const walk = (...extra: string[]) => spawnSync('git', ['--no-optional-locks', '-C', cwd, 'rev-list', ...extra, `--ancestry-path=${head}`, '--stdin'], {
    cwd, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, encoding: 'utf8', timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024, input: `${tips.join('\n')}\n^${head}\n`,
  });
  // Most PR heads are not in the local store. A tip that is here and descends from HEAD is proof on its own.
  const here = walk('--ignore-missing');
  if (here.status !== 0 || here.error) return null;
  if (here.stdout.trim()) return true;
  // Nothing found: a plain "no" only when every tip could be read.
  const all = walk();
  return all.status === 0 && !all.error ? false : null;
}

/** Lowercase assume-unchanged and S skip-worktree entries can hide unsaved changes. */
export function hiddenIndex(cwd: string): boolean | null {
  const r = git(cwd, 'ls-files', '-v', '-z');
  if (r.status !== 0 || r.error) return null;
  return r.stdout.split('\0').some(line => Boolean(line) && (/^[a-z] /u.test(line) || line.startsWith('S ')));
}

/** The host-room policy is the only source of disk lines; unmeasured hosts are not recommendations. */
export function roomForJob(root: string, observed?: { policy: ReturnType<typeof loadRoomPolicy>; hosts: ReturnType<typeof resourceFacts>['hosts']; freeGb: number; probe: typeof probeHost; now: () => number }): { ok: boolean; line?: string; why?: string } {
  const policy = observed?.policy ?? loadRoomPolicy();
  const hosts = observed?.hosts ?? resourceFacts({ fresh: true }).hosts;
  const here = hostname().split('.')[0]!.toLowerCase();
  const local = hosts.find(h => h.host.split('.')[0]!.toLowerCase() === here);
  if (!local) return { ok: false, why: `host class unknown. ${review}` };
  if (roomClass(local) !== 'local') return { ok: true };
  let path = resolve(root);
  while (!existsSync(path) && dirname(path) !== path) path = dirname(path);
  let freeGb = observed?.freeGb;
  if (freeGb === undefined) {
    try { const disk = statfsSync(path); freeGb = Number(disk.bavail) * Number(disk.bsize) / 2 ** 30; }
    catch { return { ok: false, why: `disk room unknown. ${review}` }; }
  }
  if (!Number.isFinite(freeGb)) return { ok: false, why: `disk room unknown. ${review}` };
  if (freeGb >= policy.classes.local.act_gb) return { ok: true };
  // Probe the recommendation now rather than claiming stale inventory is current room.
  const now = observed?.now ?? Date.now;
  const deadline = now() + policy.probe_ms;
  const other = hosts.find(h => {
    if (h.host === local.host || !/^[a-z0-9][a-z0-9.-]*$/iu.test(h.host) || roomClass(h) !== 'fixed' || h.health !== 'healthy' || (h.paid && !h.paidApproved) || !h.roles.includes('review')) return false;
    const remaining = deadline - now();
    if (remaining <= 0) return false;
    const measured = (observed?.probe ?? probeHost)(h.host, { timeoutMs: remaining });
    return measured.reachable && measured.diskFreeMb != null && measured.diskFreeMb / 1024 >= policy.classes.fixed.act_gb;
  });
  const line = other ? `Server with room: ${other.host}` : 'No server with measured room is available.';
  return freeGb >= policy.classes.local.less_gb ? { ok: true, line } : { ok: false, why: `${line} ${review}` };
}

export function takeJob(ref: string, seat: string, purpose: string, cwd: string, opts: HandRootOpts = {}) {
  if (!ref || !seat.trim() || !purpose.trim()) return refuse('branch or commit, --seat and --purpose are required');
  const room = roomForJob(handRoot(opts));
  if (!room.ok) return refuse(room.why ?? 'host room unknown');
  const sha = output(git(cwd, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`));
  const common = output(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  if (!sha || !common) return refuse('branch, commit or repository unknown');
  try {
    const workspace = ensureHandWorkspace({ ...opts, seat, kind: 'harness' });
    const path = join(workspace.worktreesDir, `job-${crypto.randomUUID()}`);
    // Write before creating: if the record cannot be written there is no unrecorded job.
    mkdirSync(common, { recursive: true });
    appendFileSync(join(common, 'hand-jobs.jsonl'), `${JSON.stringify({ event: 'take', path, seat, purpose, ref, at: new Date().toISOString() })}\n`);
    const add = git(cwd, 'worktree', 'add', '--detach', '--', path, sha);
    if (add.status !== 0) {
      appendFileSync(join(common, 'hand-jobs.jsonl'), `${JSON.stringify({ event: 'take-failed', path, seat, at: new Date().toISOString() })}\n`);
      return refuse(`worktree add failed: ${(add.stderr || '').trim()}`);
    }
    return { ok: true as const, path, line: room.line };
  } catch (e) { return refuse(e instanceof Error ? e.message : String(e)); }
}

/** Only registered linked trees are considered; no force, no local-ref substitute for GitHub. */
export function doneJob(path: string, cwd: string) {
  let target: string;
  try { target = realpathSync(path); } catch { return refuse('folder unknown'); }
  let trees: ReturnType<typeof listWorktrees>;
  try { trees = listWorktrees(cwd); } catch { return refuse('worktree list unknown'); }
  const tree = trees.find(t => { try { return realpathSync(t.path) === target; } catch { return false; } });
  if (!tree || !tree.head) return refuse('not a registered worktree or HEAD unknown');
  if (tree.locked) return refuse('worktree locked');
  const check = () => {
    const head = output(git(target, 'rev-parse', 'HEAD'));
    if (!head || head !== tree.head) return 'HEAD changed or unknown';
    const status = git(target, 'status', '--porcelain=v1', '--untracked-files=all');
    if (status.status !== 0) return 'status unknown';
    if (status.stdout.trim()) return 'unsaved changes or new files';
    const hidden = hiddenIndex(target);
    if (hidden !== false) return hidden === null ? 'index flags unknown' : 'hidden index changes possible';
    const gitdir = output(git(target, 'rev-parse', '--absolute-git-dir'));
    if (!gitdir) return 'git directory unknown';
    if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'].some(f => existsSync(join(gitdir, f)))) return 'unfinished merge or operation';
    const ignored = git(target, 'status', '--porcelain=v1', '-z', '--ignored');
    const work = ignored.status === 0 ? ignoredWork(target, ignored.stdout) : null;
    if (work === null || work.length) return work === null ? 'ignored files unknown' : `ignored files: ${work.join(', ')}`;
    const cwds = processCwds(true);
    if (cwds === null) return 'process cwd unknown';
    if (cwdInside(cwds.map(p => { try { return realpathSync(p); } catch { return resolve(p); } }), target)) return 'a process works in it';
    return null;
  };
  const why = check(); if (why) return refuse(why);
  const onGithub = githubContains(target, tree.head);
  if (onGithub !== true) return refuse(onGithub === null ? 'GitHub proof unknown' : 'HEAD not on GitHub');
  const again = check(); if (again) return refuse(again);
  const removed = git(cwd, 'worktree', 'remove', '--', target);
  if (removed.status !== 0) return refuse(`git worktree remove refused: ${(removed.stderr || '').trim()}`);
  return { ok: true as const, path: target };
}
