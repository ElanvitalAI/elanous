import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubContains, githubTips, hiddenIndex, roomForJob } from './job-worktree.js';
import { reclaimWorktrees } from '../reap/worktree-reclaim.js';
import { loadRoomPolicy } from '../../guardian/host-room.js';
import type { resourceFacts } from '../resource-facts/facts.js';

const oldPath = process.env.PATH;
// Bound each isolated Git fixture subprocess; this is a test hang guard, not a product threshold.
const FIXTURE_TIMEOUT_MS = 10_000;
afterEach(() => { process.env.PATH = oldPath; });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: FIXTURE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'job-proof-')), repo = join(root, 'repo'), remote = join(root, 'remote.git');
  git(root, 'init', '--bare', remote); git(root, 'init', '-b', 'main', repo); git(repo, 'remote', 'add', 'origin', remote);
  writeFileSync(join(repo, 'work'), 'base'); git(repo, 'add', 'work');
  git(repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'base');
  git(repo, 'push', 'origin', 'main');
  return { root, repo, remote };
}

test('current branch and PR tips prove exact heads and local ancestry; absent objects and remote fail closed', () => {
  const { root, repo, remote } = fixture();
  const base = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'work'), 'next'); git(repo, 'add', 'work');
  git(repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'next');
  const next = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'push', 'origin', 'HEAD:refs/pull/123/head');
  const tips = githubTips(repo)!;
  expect(tips).toContain(next); expect(githubContains(repo, next, tips)).toBe(true);
  git(repo, 'push', 'origin', 'HEAD:refs/heads/main');
  expect(githubContains(repo, base, githubTips(repo))).toBe(true);
  expect(githubContains(repo, 'a'.repeat(40), [next])).toBeNull();
  expect(githubContains(repo, base, ['b'.repeat(40)])).toBeNull();
  expect(githubContains(repo, base, ['b'.repeat(40), next])).toBe(true);
  expect(githubContains(repo, next, ['b'.repeat(40), base])).toBeNull();
  expect(githubContains(repo, next, [base])).toBe(false);
  git(repo, 'remote', 'set-url', 'origin', join(root, 'missing'));
  expect(githubTips(repo)).toBeNull(); expect(githubContains(repo, base)).toBeNull();
  expect(existsSync(remote)).toBe(true);
});

test('hidden index entries stay visible to safety check, including both flags', () => {
  const { repo } = fixture();
  expect(hiddenIndex(repo)).toBe(false);
  git(repo, 'update-index', '--assume-unchanged', 'work'); writeFileSync(join(repo, 'work'), 'unsaved');
  expect(git(repo, 'status', '--porcelain')).toBe(''); expect(hiddenIndex(repo)).toBe(true);
  git(repo, 'update-index', '--no-assume-unchanged', 'work');
  git(repo, 'update-index', '--skip-worktree', 'work'); expect(hiddenIndex(repo)).toBe(true);
});

test('room between less and act allows take without a recommendation and has one total probe budget', () => {
  const policy = loadRoomPolicy();
  const local = { host: hostname().split('.')[0]!, paid: false, roles: [], health: 'healthy' };
  const remote = (host: string) => ({ host, paid: true, paidApproved: true, roles: ['review'], health: 'healthy' });
  const hosts = [local, remote('server-a'), remote('server-b')] as unknown as ReturnType<typeof resourceFacts>['hosts'];
  let clock = 1000, calls = 0;
  const probe = ((host: string, opts: { timeoutMs?: number }) => { calls++; expect(opts.timeoutMs).toBe(policy.probe_ms); clock += policy.probe_ms; return { host, reachable: false, load1: null, ncpu: null }; }) as typeof import('../resource-facts/host-probe.js').probeHost;
  const obs = { policy, hosts, freeGb: (policy.classes.local.less_gb + policy.classes.local.act_gb) / 2, probe, now: () => clock };
  const result = roomForJob('.', obs);
  expect(result.ok).toBe(true); expect(result.line).toContain('No server'); expect(calls).toBe(1);
  const low = roomForJob('.', { ...obs, hosts: [local] as unknown as typeof hosts, freeGb: policy.classes.local.less_gb - 0.01 });
  expect(low.ok).toBe(false); expect(low.why).toContain('git show'); expect(low.why).toContain('review folder');
});

test('GitHub reclaimer proof is opted in, six-hour minimum, listing-only and fetches tips once per pass', () => {
  const { root, repo } = fixture(), tree = join(root, 'tree'), tree2 = join(root, 'tree2');
  git(repo, 'worktree', 'add', '--detach', tree, 'main');
  writeFileSync(join(tree, 'work'), 'unmerged'); git(tree, 'add', 'work');
  git(tree, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'not in main');
  git(tree, 'push', 'origin', 'HEAD:refs/heads/job'); git(repo, 'worktree', 'add', '--detach', tree2, git(tree, 'rev-parse', 'HEAD'));
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8', timeout: FIXTURE_TIMEOUT_MS }).trim();
  const log = join(root, 'calls');
  writeFileSync(join(root, 'git'), `#!/bin/sh\ncase "$*" in *ls-remote*) echo call >> '${log}' ;; esac\nexec '${realGit}' "$@"\n`); chmodSync(join(root, 'git'), 0o755);
  process.env.PATH = `${root}:${oldPath}`;
  const input = { repoGit: join(repo, '.git'), originMain: 'main', stateRoot: root, apply: false, policy: { minAgeH: 1, maxPerRun: 10, keepPrefixes: [], countMax: 10 }, cwds: () => [] };
  const at = (hours: number) => Date.now() + hours * 3_600_000;
  expect(reclaimWorktrees({ ...input, nowMs: at(7) }).removed).toHaveLength(0);
  expect(reclaimWorktrees({ ...input, nowMs: at(5), githubList: true }).removed).toHaveLength(0);
  writeFileSync(log, '');
  expect(reclaimWorktrees({ ...input, nowMs: at(7), githubList: true }).removed).toHaveLength(2);
  expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['call']);
  expect(() => reclaimWorktrees({ ...input, nowMs: at(7), githubList: true, apply: true })).toThrow('listing only');
  expect(existsSync(tree)).toBe(true);
});
