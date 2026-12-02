// WORK-NEXT-GIT-SINGLE-FLIGHT — 20 hands asking at once cost ≤ 1 git process; a repeat inside the TTL costs 0.
// Expectations are literals (counts · shas from the test's own git setup), never derived from the product.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cacheOnlyGitRunner, commitTimes, readRefSha, resetGitReadCacheMemo, sharedRead } from './index.js';
import { seatPhaseMs } from '../../tui/work-pull-knock.js';

const KIT = join(import.meta.dir, 'index.ts');
const TRIAGE = join(import.meta.dir, '../../release-loop/green-triage.ts');
let root = '';
let repo = '';
let shimDir = '';
let counter = '';
let realGit = '';
const shas: string[] = [];

const git = (args: string[], cwd = repo): string => {
  const r = spawnSync(realGit, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-02T01:00:00Z', GIT_COMMITTER_DATE: '2026-12-02T01:00:00Z' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
/** git invocations recorded by the PATH shim whose argv contains `word` */
const gitLines = (): string[] => (existsSync(counter) ? readFileSync(counter, 'utf8').split('\n').filter(Boolean) : []);
const gitCalls = (word: string): number => gitLines().filter((l) => l.includes(word)).length;

beforeAll(() => {
  realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  root = mkdtempSync(join(tmpdir(), 'git-read-cache-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@example.invalid']);
  git(['config', 'user.name', 't']);
  for (const n of [1, 2, 3]) { writeFileSync(join(repo, `f${n}.txt`), `${n}\n`); git(['add', '.']); git(['commit', '-q', '-m', `c${n}`]); shas.push(git(['rev-parse', 'HEAD'])); }
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  shimDir = join(root, 'shim');
  mkdirSync(shimDir);
  counter = join(root, 'git-calls.log');
  // count only the outermost git a process starts: a wrapper git on PATH (a host's guard bin) re-entering this shim is the same process tree
  writeFileSync(join(shimDir, 'git'), `#!/bin/sh\nif [ -z "$GRC_SHIM_IN" ]; then echo "$*" >> "${counter}"; fi\nGRC_SHIM_IN=1 exec "${realGit}" "$@"\n`);
  chmodSync(join(shimDir, 'git'), 0o755);
});
afterAll(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* tmp */ } });

/** N processes started together, each running `body` (JS) with the git shim first on PATH and its own cache dir env. */
async function hands(n: number, body: string, cacheDir: string): Promise<string[]> {
  const env = { ...process.env, PATH: `${shimDir}:${process.env.PATH}`, ELANOUS_GIT_READ_CACHE_DIR: cacheDir };
  const procs = Array.from({ length: n }, () => Bun.spawn([process.execPath, '-e', body], { env, stdout: 'pipe', stderr: 'pipe' }));
  const outs = await Promise.all(procs.map(async (p) => { const [o, e] = [await new Response(p.stdout).text(), await new Response(p.stderr).text()]; await p.exited; if (p.exitCode !== 0) throw new Error(e); return o.trim(); }));
  return outs;
}

describe('work next git single-flight (20 hands)', () => {
  test('20 hands read the origin/main merge log at once → ≤ 1 git log · all see the 3 merges · repeat → 0', async () => {
    rmSync(counter, { force: true });
    const cache = join(root, 'cache-merge');
    const body = `const t = require(${JSON.stringify(TRIAGE)}); const r = t.cachedMergeLog(${JSON.stringify(repo)}); console.log(r.ok ? r.log.trim().split('\\n').length : -1);`;
    const outs = await hands(20, body, cache);
    expect(outs).toEqual(Array.from({ length: 20 }, () => '3'));
    expect(gitLines()).toEqual(['log origin/main --first-parent --format=%H%x09%s']);
    const before = gitCalls('');
    const again = await hands(20, body, cache);
    expect(again.every((o) => o === '3')).toBe(true);
    expect(gitCalls('') - before).toBe(0);
  }, 60_000);

  test('20 hands ask the same 3 commit times at once → one batch (2 git: presence ⊕ log) · repeat → 0 git', async () => {
    rmSync(counter, { force: true });
    const cache = join(root, 'cache-ct');
    const body = `const k = require(${JSON.stringify(KIT)}); const m = k.commitTimes(${JSON.stringify(repo)}, ${JSON.stringify(shas)}); console.log([...m.values()].join(','));`;
    const outs = await hands(20, body, cache);
    // 2026-12-02T01:00:00Z = 1796173200
    expect(outs).toEqual(Array.from({ length: 20 }, () => '1796173200,1796173200,1796173200'));
    // one batch for all 20 hands: the feature-overlap batch reader's presence check ⊕ its log (never one per hand / per sha)
    expect(gitLines()).toEqual([`-C ${repo} cat-file --batch-check=%(objectname) %(objecttype)`, `-C ${repo} log --no-walk=unsorted --format=%H %ct ${shas.join(' ')}`]);
    const before = gitCalls('');
    expect(await hands(20, body, cache)).toEqual(Array.from({ length: 20 }, () => '1796173200,1796173200,1796173200'));
    expect(gitCalls('') - before).toBe(0);
  }, 60_000);
});

describe('sharedRead', () => {
  test('inside the TTL the second read does not compute · a new validity token does', () => {
    const dir = join(root, 'cache-sr');
    let n = 0;
    let t = 1_000_000;
    const opts = { ttlMs: 60_000, dir, now: () => t };
    expect(sharedRead('k', opts, () => ++n)).toBe(1);
    t += 59_000;
    expect(sharedRead('k', opts, () => ++n)).toBe(1);
    t += 2_000;
    expect(sharedRead('k', opts, () => ++n)).toBe(2);
    expect(sharedRead('v', { ttlMs: 0, valid: 'aaa', dir, now: () => t }, () => 'A')).toBe('A');
    expect(sharedRead('v', { ttlMs: 0, valid: 'aaa', dir, now: () => t + 9_999_999 }, () => 'B')).toBe('A');
    expect(sharedRead('v', { ttlMs: 0, valid: 'bbb', dir, now: () => t }, () => 'C')).toBe('C');
  });
  test('an unusable cache dir falls back to computing (fail-open)', () => {
    const file = join(root, 'not-a-dir');
    writeFileSync(file, 'x');
    expect(sharedRead('k', { ttlMs: 60_000, dir: join(file, 'sub') }, () => 'computed')).toBe('computed');
  });
});

describe('cache-only git runner (claim-time overlap map)', () => {
  test('answers presence and time from the shared file and never spawns git', () => {
    resetGitReadCacheMemo();
    const dir = join(root, 'cache-runner');
    commitTimes(repo, [shas[0]!], { dir }); // warm one sha (real git)
    rmSync(counter, { force: true });
    const oldPath = process.env.PATH;
    process.env.PATH = `${shimDir}:${oldPath}`;
    try {
      const run = cacheOnlyGitRunner({ dir });
      expect(run(repo, ['cat-file', '-e', `${shas[0]}^{commit}`], 1000).status).toBe(0);
      expect(run(repo, ['cat-file', '-e', `${shas[1]}^{commit}`], 1000).status).toBe(1);
      expect(run(repo, ['log', '-1', '--format=%ct', shas[0]!], 1000)).toEqual({ status: 0, out: '1796173200\n' });
      expect(run(repo, ['log', '--no-walk=unsorted', '--format=%H %ct', shas[0]!, shas[1]!], 1000)).toEqual({ status: 0, out: `${shas[0]} 1796173200\n` });
      expect(run(repo, ['diff', '--name-only', 'origin/main...x'], 1000).status).toBe(null);
      expect(run(repo, ['for-each-ref', 'refs/remotes/origin/pr/'], 1000).status).toBe(null);
      expect(run.calls).toBe(6);
      expect(gitCalls('')).toBe(0);
    } finally { process.env.PATH = oldPath; }
  });
});

describe('readRefSha (no git)', () => {
  test('loose ref · packed ref · linked worktree · absent', () => {
    expect(readRefSha(repo, 'refs/remotes/origin/main')).toBe(shas[2]!);
    git(['update-ref', 'refs/remotes/origin/release/0.4.9', shas[0]!]);
    git(['pack-refs', '--all']);
    expect(readRefSha(repo, 'refs/remotes/origin/release/0.4.9')).toBe(shas[0]!);
    expect(readRefSha(repo, 'refs/remotes/origin/main')).toBe(shas[2]!);
    const wt = join(root, 'wt');
    git(['worktree', 'add', '-q', '--detach', wt, shas[1]!]);
    expect(readRefSha(wt, 'refs/remotes/origin/main')).toBe(shas[2]!);
    expect(readRefSha(repo, 'refs/remotes/origin/release/0.0.0')).toBe(null);
    expect(readRefSha(join(root, 'shim'), 'refs/remotes/origin/main')).toBe(null);
  });
});

describe('knock phase (hands do not poll in the same second)', () => {
  test('same seat = same phase · 20 hands spread over ≥ 15 distinct 3-second slots of the 60 s interval', () => {
    expect(seatPhaseMs('HAND-01', 60_000)).toBe(seatPhaseMs('hand-01', 60_000));
    const seats = Array.from({ length: 20 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
    const phases = seats.map((s) => seatPhaseMs(s, 60_000));
    expect(phases.every((p) => p >= 0 && p < 60_000)).toBe(true);
    expect(new Set(phases.map((p) => Math.floor(p / 3_000))).size).toBeGreaterThanOrEqual(15);
    expect(seatPhaseMs('HAND-01', 0)).toBe(0);
  });
});
