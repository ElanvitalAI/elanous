// GIT-PR-REFS-FOREACH: the PR-ref sync reads every open head with ONE git for-each-ref (was one rev-parse per PR).
// Sim universe: a bare «origin» with 600 refs/pull/<N>/head + a local repo, driven through the real refreshLocalGitLatest.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from './index.js';
import { defaultLocalGitRunner, refreshLocalGitLatest, type LocalGitRunner, type SnapshotTarget } from './open-pr-snapshot.js';

const N_PRS = 600;
const TARGET: SnapshotTarget = { slug: 'org/repo' };
const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
const PREFIX = policy.localGitLatest.prRefPrefix.replace(/\/+$/, '');
const T0 = Date.parse('2026-12-07T10:00:00.000Z');

let root = '';
let origin = '';
let local = '';
let expectedHeads: Record<string, string>;
const prs = Array.from({ length: N_PRS }, (_, i) => i + 1);

function git(cwd: string, args: string[], input?: string): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', input });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const sha = (repo: string, ref: string) => git(repo, ['rev-parse', '--verify', ref]);

/** Counting wrapper around the module's own runner; `stubFetch` answers fetch rc=0 without touching the network. */
function counting(stubFetch = false): { run: LocalGitRunner; calls: string[][] } {
  const calls: string[][] = [];
  const run: LocalGitRunner = (cwd, args, t) => {
    calls.push([...args]);
    if (stubFetch && args[0] === 'fetch') return { status: 0, stdout: '', stderr: '' };
    return defaultLocalGitRunner(cwd, args, t);
  };
  return { run, calls };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'gh-gov-pr-refs-foreach-'));
  origin = join(root, 'origin.git');
  local = join(root, 'local');
  spawnSync('git', ['init', '-q', '--bare', origin]);
  spawnSync('git', ['init', '-q', local]);
  git(local, ['remote', 'add', 'origin', origin]);
  // 1 main commit + one distinct commit per PR, directly at its final ref.
  const who = 'sim <sim@local> 1700000000 +0000';
  let fi = `commit refs/heads/main\nmark :1\ncommitter ${who}\ndata 4\nmain\n\n`;
  for (const n of prs) fi += `commit refs/pull/${n}/head\nmark :${n + 1}\ncommitter ${who}\ndata ${String(n).length}\n${n}\nfrom :1\n\n`;
  const r = spawnSync('git', ['-C', origin, 'fast-import', '--quiet'], { input: fi, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  expectedHeads = Object.fromEntries(git(origin, ['show-ref']).split('\n').flatMap(line => {
    const match = /^([0-9a-f]{40}) refs\/pull\/(\d+)\/head$/.exec(line);
    return match ? [[match[2]!, match[1]!]] : [];
  }));
});
afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

test('unreadable PR preserves the last complete open-PR snapshot', async () => {
  const { readOpenPrSnapshot } = await import('./open-pr-snapshot.js');
  const stateRoot = mkdtempSync(join(root, 'state-preserve-'));
  const target = { slug: 'sim/repo' };
  let now = 0;
  let unreadable = false;
  const run = (args: string[]) => {
    if (args[0] === 'pr') return unreadable
      ? { ok: true, exitCode: 0, stdout: JSON.stringify([{ number: 7, headRefOid: 'b'.repeat(40), title: 'kept' }]), stderr: '' }
      : { ok: true, exitCode: 0, stdout: JSON.stringify([{ number: 7, headRefOid: 'a'.repeat(40), title: 'kept', files: [{ path: 'src/kept.ts' }] }]), stderr: '' };
    return { ok: true, exitCode: 0, stdout: JSON.stringify({ data: { repository: { p7: null } }, errors: [{ path: ['repository', 'p7'] }] }), stderr: '' };
  };
  const deps = { stateRoot, now: () => now, policy, run, sleep: () => {} };
  try {
    const complete = readOpenPrSnapshot(target, deps);
    unreadable = true;
    now = policy.snapshot.ttlSec * 1000 + 1;
    const preserved = readOpenPrSnapshot(target, deps);
    expect(complete.prs).toEqual([{ number: 7, headRefOid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: 'kept', files: [{ path: 'src/kept.ts' }] }]);
    expect(preserved.prs).toEqual([{ number: 7, headRefOid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: 'kept', files: [{ path: 'src/kept.ts' }] }]);
    expect(preserved.fetchedAt).toBe(0);
    expect(preserved.source).toBe('stale');
    expect(preserved.skipped).toBeUndefined();
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

describe('GIT-PR-REFS-FOREACH refresh', () => {
  test(`600 open PRs: one refresh = ≤ 4 git calls and every head equals its ref sha`, () => {
    const stateRoot = mkdtempSync(join(root, 'state-'));
    const { run, calls } = counting();
    const res = refreshLocalGitLatest(TARGET, { stateRoot, repo: local, now: () => T0, policy, prNumbers: prs, git: run, allOpen: true, force: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    console.log(`[GIT-PR-REFS-FOREACH] prs=${N_PRS} git_calls=${calls.length} (${calls.map(c => c[0]).join(' · ')})`);
    expect(calls.length).toBeLessThanOrEqual(4);
    expect(calls.filter(c => c[0] === 'for-each-ref').length).toBe(1);
    expect(calls.some(c => c[0] === 'rev-parse' && String(c[2] ?? '').startsWith(PREFIX))).toBe(false);
    expect(res.missingPrs).toEqual([]);
    expect(Object.keys(res.state.prHeads).length).toBe(N_PRS);
    expect(res.state.prHeads).toEqual(expectedHeads);
    expect(res.state.mainSha).toBe(sha(origin, 'refs/heads/main'));
  });

  test('(a) a PR in the open list with no ref → missingPrs', () => {
    const stateRoot = mkdtempSync(join(root, 'state-'));
    const { run, calls } = counting(true);
    const res = refreshLocalGitLatest(TARGET, { stateRoot, repo: local, now: () => T0, policy, prNumbers: [1, 2, 99999], git: run, allOpen: true, force: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.missingPrs).toEqual([99999]);
    expect(res.state.prHeads['99999']).toBeUndefined();
    expect(res.state.prHeads['1']).toBe(sha(local, `${PREFIX}/1`));
    expect(res.state.prHeads['2']).toBe(sha(local, `${PREFIX}/2`));
    expect(calls.length).toBeLessThanOrEqual(4);
  });

  test('a failed ref scan does not publish a fresh snapshot with missing heads', () => {
    const stateRoot = mkdtempSync(join(root, 'state-'));
    const { run } = counting(true);
    const deps = { stateRoot, repo: local, policy, prNumbers: [1, 2], allOpen: true, force: true };
    const initial = refreshLocalGitLatest(TARGET, { ...deps, now: () => T0, git: run });
    expect(initial.ok).toBe(true);

    const result = refreshLocalGitLatest(TARGET, {
      ...deps,
      now: () => T0 + 1_000,
      git: (cwd, args, timeout) => args[0] === 'for-each-ref'
        ? { status: 1, stdout: '', stderr: 'ref scan failed' }
        : run(cwd, args, timeout),
    });
    expect(result.ok).toBe(false);
    expect(result.state.lastOkAt).toBe(T0);
    expect(result.state.prHeads).toEqual(initial.state.prHeads);
  });

  test('(b) partial refresh updates the named PR and keeps the other heads untouched', () => {
    const stateRoot = mkdtempSync(join(root, 'state-'));
    const full = refreshLocalGitLatest(TARGET, { stateRoot, repo: local, now: () => T0, policy, prNumbers: prs, allOpen: true, force: true });
    expect(full.ok).toBe(true);
    if (!full.ok) return;
    const before = { ...full.state.prHeads };
    // PR 5 moves on origin; PR 6's local ref is moved too but it is NOT named, so its recorded head must stay.
    git(origin, ['update-ref', 'refs/pull/5/head', sha(origin, 'refs/pull/7/head')]);
    git(local, ['update-ref', `${PREFIX}/6`, sha(origin, 'refs/heads/main')]);
    const { run, calls } = counting();
    const part = refreshLocalGitLatest(TARGET, { stateRoot, repo: local, now: () => T0 + 1_000, policy, prNumbers: [5], git: run, force: true });
    expect(part.ok).toBe(true);
    if (!part.ok) return;
    expect(calls.length).toBeLessThanOrEqual(4);
    expect(part.missingPrs).toEqual([]);
    expect(part.state.prHeads['5']).toBe(sha(origin, 'refs/pull/7/head'));
    expect(part.state.prHeads['6']).toBe(before['6']!);
    for (const n of prs) if (n !== 5) expect(part.state.prHeads[String(n)]).toBe(before[String(n)]!);
    git(local, ['update-ref', `${PREFIX}/6`, before['6']!]);
  });

  test('(c) a ref whose name is not a number is ignored', () => {
    const stateRoot = mkdtempSync(join(root, 'state-'));
    const main = sha(local, 'refs/remotes/origin/main');
    git(local, ['update-ref', `${PREFIX}/feature-x`, main]);
    git(local, ['update-ref', `${PREFIX}/12abc`, main]);
    git(local, ['update-ref', `${PREFIX}/0`, main]);
    const { run } = counting(true);
    const res = refreshLocalGitLatest(TARGET, { stateRoot, repo: local, now: () => T0, policy, prNumbers: [3, 12], git: run, allOpen: true, force: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Object.keys(res.state.prHeads).sort()).toEqual(['12', '3']);
    expect(res.state.prHeads['12']).toBe(sha(local, `${PREFIX}/12`));
    expect(res.state.prHeads['12']).not.toBe(main);
    expect(res.missingPrs).toEqual([]);
  });
});
