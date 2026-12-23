// MISSION-PUSH-SCOPE — the approval review refused pushes because nothing in the mission said whose repository it was (12-22: 12 of 717
// codex missions; two stopped there). The owner approved three facts for our own repository. This puts exactly those facts into the
// goal text; it approves nothing and changes no review setting. Off by default (graphs/policies/mission-push-scope.yaml).
// Observe = the scope on the mission record and a `push.scope` event at its end. Judge = the checkout's own push log and GitHub's list
// of PRs for the pushed commits. Hand over = a push or PR outside the scope is named in the event for a person; nothing is undone here.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';

export interface PushScopePolicy { enabled: boolean; repo: string; branchPrefix: string; base: string; readTimeoutMs: number }
export interface PushScope { readonly repo: string; readonly branch: string; readonly base: string }
type Run = (command: string, args: readonly string[]) => { status: number | null; stdout: string };

export function parsePushScopePolicy(raw: unknown): PushScopePolicy {
  const p = (raw ?? {}) as Record<string, unknown>, ms = Number(p.read_timeout_sec) * 1000;
  if (typeof p.enabled !== 'boolean' || !/^[\w.-]+\/[\w.-]+$/.test(String(p.repo)) || !/^[\w.-]+\/$/.test(String(p.branch_prefix)) || !/^[\w./-]+$/.test(String(p.base)) || !(ms > 0))
    throw new Error('Invalid mission-push-scope policy');
  return { enabled: p.enabled, repo: String(p.repo), branchPrefix: String(p.branch_prefix), base: String(p.base), readTimeoutMs: ms };
}
/** For one launch on a mission host, which has no ledger of its own: the launcher passes `on` while the HQ switch is on (launchEnv). */
export const PUSH_SCOPE_ENV = 'ELANOUS_MISSION_PUSH_SCOPE';
export function readPushScopePolicy(stateRoot?: string): PushScopePolicy {
  const file = 'mission-push-scope.yaml';
  return parsePushScopePolicy(withOpsValues(file, parse(readFileSync(join(policiesDir(), file), 'utf8')), { stateRoot }));
}
/** What a launcher here adds for a mission on another host: the switch while it is on, nothing while it is off or cannot be read. */
export function pushScopeEnv(stateRoot?: string): Record<string, string> {
  try { return readPushScopePolicy(stateRoot).enabled ? { [PUSH_SCOPE_ENV]: 'on' } : {}; }
  catch (error) { debug.log('agent-mission', 'push-scope-none', { launcher: true, why: String(error) }, { level: 'warn' }); return {}; }
}
export const commandIn = (cwd: string, timeout: number): Run => (command, args) => {
  const r = spawnSync(command, [...args], { cwd, encoding: 'utf8', timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return { status: r.status, stdout: r.stdout ?? '' };
};

/** owner/name of a GitHub https or ssh address; anything else (another host, a path, a look-alike) is null. */
export const githubRepo = (address: string): string | null =>
  /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(address.trim())?.[1] ?? null;

/** The scope of a checkout, or why it gets none. The branch is the one the launcher checked out; the mission has no say in it. */
export function pushScopeOf(run: Run, p: PushScopePolicy): PushScope | { none: string } {
  const read = (...args: string[]) => { const r = run('git', args); return r.status === 0 ? r.stdout.trim() : ''; };
  // every push address counts: origin may push somewhere else than it fetches from
  const addresses = read('remote', 'get-url', '--push', '--all', 'origin').split('\n').filter(Boolean);
  if (!addresses.length || addresses.some(a => githubRepo(a)?.toLowerCase() !== p.repo.toLowerCase())) return { none: 'origin is not the approved repository' };
  const branch = read('symbolic-ref', '--short', 'HEAD');
  if (!branch.startsWith(p.branchPrefix) || !/^[\w./-]+$/.test(branch) || branch === p.branchPrefix) return { none: `the checkout is not on a ${p.branchPrefix} branch` };
  return { repo: p.repo, branch, base: p.base };
}

/** The approved wording (owner, 12-22 14:15). Do not widen it: a change here needs the owner's word. */
export const pushScopeText = (s: PushScope): string => `Repository facts and the push scope the owner approved for this mission:
1. This repository is github.com/${s.repo}, a private repository we own. You can check it with \`gh repo view ${s.repo} --json nameWithOwner,isPrivate,viewerPermission\`.
2. Push only to the one branch ${s.branch}. Never force-push.
3. Open one PR against ${s.base}. Do not merge it.`;

export interface PushScopeUse { pushes: number; prs: number | null; outside: string[] }
/** What the mission really pushed and opened since `since`. `prs: null` = GitHub could not be read, never «none». */
export function pushScopeUse(run: Run, s: PushScope, since: string): PushScopeUse {
  const git = (...args: string[]) => run('git', args), start = Date.parse(since), outside: string[] = [];
  // this worktree's own commits: other missions may share the repository's remote refs
  const mine = new Set((git('reflog', 'show', '--format=%H', 'HEAD').stdout).split('\n').filter(Boolean));
  const pushed = new Map<string, string[]>();
  for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin').stdout.split('\n').filter(Boolean)) {
    const rows = git('reflog', 'show', '--date=unix', '--format=%H%x09%gd%x09%gs', ref).stdout.split('\n').filter(Boolean).map(l => l.split('\t'));
    rows.forEach(([sha, at, how], i) => {
      if (how !== 'update by push' || !mine.has(sha!) || Number(/@\{(\d+)/.exec(at!)?.[1]) * 1000 < Math.floor(start / 1000) * 1000) return;
      const branch = ref.slice('refs/remotes/origin/'.length), old = rows[i + 1]?.[0];
      pushed.set(branch, [...pushed.get(branch) ?? [], sha!]);
      if (branch !== s.branch) outside.push(`pushed branch ${branch}`);
      if (old && git('merge-base', '--is-ancestor', old, sha!).status === 1) outside.push(`forced ${branch}`);
    });
  }
  const pushes = [...pushed.values()].flat().length, prs = new Map<number, { base: string; head: string; merged: boolean }>();
  let read = true;
  for (const sha of new Set([...pushed.values()].map(shas => shas[0]!))) {
    try {
      const r = run('gh', ['api', `repos/${s.repo}/commits/${sha}/pulls`]);
      if (r.status !== 0) throw new Error('unread');
      for (const pr of JSON.parse(r.stdout) as { number: number; created_at: string; merged_at: string | null; base: { ref: string }; head: { ref: string } }[])
        if (Date.parse(pr.created_at) >= start) prs.set(pr.number, { base: pr.base.ref, head: pr.head.ref, merged: !!pr.merged_at });
    } catch { read = false; }
  }
  for (const [n, pr] of prs) {
    if (pr.base !== s.base || pr.head !== s.branch) outside.push(`PR #${n} ${pr.head} -> ${pr.base}`);
    if (pr.merged) outside.push(`PR #${n} was merged before the mission ended`);
  }
  if (prs.size > 1) outside.push(`${prs.size} PRs instead of one`);
  return { pushes, prs: read ? prs.size : null, outside };
}

/** The scope for a mission started in `cwd` when the switch is on: in the ledger here, or carried by the launcher. The carried switch
 *  counts for codex only: the owner's approval was about codex missions (12-22), so this way opens for no other agent. */
export function launchPushScope(root: string, cwd: string, agent: string, env: Readonly<Record<string, string | undefined>> = process.env): PushScope | undefined {
  try {
    const policy = readPushScopePolicy(root);
    if (!policy.enabled && !(agent === 'codex' && env[PUSH_SCOPE_ENV] === 'on')) return undefined;
    const scope = pushScopeOf(commandIn(cwd, policy.readTimeoutMs), policy);
    if (!('none' in scope)) return scope;
    debug.log('agent-mission', 'push-scope-none', { cwd, why: scope.none });
  } catch (error) { debug.log('agent-mission', 'push-scope-none', { cwd, why: String(error) }, { level: 'warn' }); }
  return undefined;
}
/** The end-of-mission count, as the event's one line. A use outside the scope is also logged as an error. */
export function endPushScope(root: string, record: { missionId: string; cwd: string; createdAt: string }, scope: PushScope, run?: Run): string {
  try {
    const use = pushScopeUse(run ?? commandIn(record.cwd, readPushScopePolicy(root).readTimeoutMs), scope, record.createdAt);
    if (use.outside.length) debug.log('agent-mission', 'push-outside-scope', { missionId: record.missionId, ...use }, { level: 'error' });
    return JSON.stringify({ branch: scope.branch, ...use, outsideCount: use.outside.length });
  } catch (error) { return JSON.stringify({ branch: scope.branch, unread: String(error).slice(0, 200) }); }
}
