// LAND-GRAPH-GH-CALL-BUDGET proof scenes: one land run's landed-PR reads stay ≤ policy (12-18: ~140 `gh pr view` per run on the
// parents of 128 open fleet proposals) · merged is detected from local git «(#N)» · a merged PR's facts are read from GitHub once.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createLandedReader, gitAt, mainMergedIndexPath, landedFactsPath, landedReadPolicyPath, liveLandedReadPolicy, memoMainMergedIndex, parseLandedReadPolicy,
  readMainMergedIndex, type GitRun, type LandedReadPolicy, type MainMergedIndex,
} from './landed-local.js';
import type { PrInfo } from './land-graph.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'landed-local-'));
// 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
const POLICY: LandedReadPolicy = { readsPerRun: 5, budgetWindowSec: 300, negativeTtlSec: 3600, cacheMax: 3000, mainLogMaxCommits: 20_000 };
const merged = (n: number, sha = 'a'.repeat(40)): PrInfo =>
  ({ number: n, head: 'b'.repeat(40), base: 'main', draft: false, state: 'MERGED', title: `t${n}`, author: 'TC', files: ['src/x.ts'], mergeSha: sha } as PrInfo);
const indexOf = (nums: number[], oldestPr = 1): MainMergedIndex =>
  ({ merges: new Map(nums.map(n => [n, { sha: `${String(n).padStart(4, '0')}${'c'.repeat(36)}`, committedAt: '2026-12-18T00:00:00+09:00' }])), oldestPr });

describe('policy', () => {
  test('the shipped policy parses · reads_per_run is small and positive', () => {
    const p = parseLandedReadPolicy(readFileSync(landedReadPolicyPath(), 'utf8'));
    // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
    expect(p.readsPerRun).toBeGreaterThan(0);
    // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
    expect(p.readsPerRun).toBeLessThanOrEqual(10);
    expect(liveLandedReadPolicy()).toEqual(p);
  });
  test('an unreadable policy is the strictest budget (0 GitHub reads), never unbounded', () => {
    expect(liveLandedReadPolicy('/nonexistent/land-gh-reads.yaml').readsPerRun).toBe(0);
    expect(() => parseLandedReadPolicy('reads_per_run: -1')).toThrow();
  });
});

describe('proof: one land run over 128 fleet-proposal parents', () => {
  // 100 parents still OPEN (snapshot) · 20 squash-landed on local main · 8 closed unmerged (inside the local history).
  const open = Array.from({ length: 100 }, (_, i) => 1000 + i);
  const landed = Array.from({ length: 20 }, (_, i) => 2000 + i);
  const closed = Array.from({ length: 8 }, (_, i) => 3000 + i);
  const parents = [...open, ...landed, ...closed];
  const mk = (root: string, calls: number[], now = () => 0) => createLandedReader({
    stateRoot: root, policy: POLICY, now,
    openNumbers: () => new Set(open),
    mainIndex: () => indexOf(landed, 500),
    ghRead: n => { calls.push(n); return merged(n, indexOf(landed, 500).merges.get(n)?.sha); },
  });

  test('run 1: gh reads ≤ reads_per_run · open and closed parents cost 0 · the rest wait for the next run', () => {
    const root = tmp(); const calls: number[] = [];
    const r = mk(root, calls);
    const answers = parents.map(n => r.landedPr(n));
    expect(calls.length).toBe(POLICY.readsPerRun);
    expect(calls.every(n => landed.includes(n))).toBe(true);
    expect(answers.filter(a => a?.state === 'MERGED').length).toBe(POLICY.readsPerRun);
    // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
    expect(r.stats()).toMatchObject({ localOpen: 100, localNotOnMain: 8, gh: 5, budget: 15 });
  });

  test('later runs: cached merged facts cost 0 · the whole set is warm after ⌈20/5⌉ runs · then every run is 0 gh reads', () => {
    const root = tmp(); const calls: number[] = [];
    for (let run = 0; run < 4; run++) { const r = mk(root, calls); for (const n of parents) r.landedPr(n); }
    expect(calls.length).toBe(20);
    expect(new Set(calls).size).toBe(20); // each merged PR read once, ever
    const r = mk(root, calls);
    const answers = parents.map(n => r.landedPr(n));
    expect(calls.length).toBe(20);
    expect(answers.filter(a => a?.state === 'MERGED').map(a => a!.number)).toEqual(landed);
    expect(r.stats()).toMatchObject({ gh: 0, cache: 20 });
    const file = JSON.parse(readFileSync(landedFactsPath(root), 'utf8')) as { merged: Record<string, unknown> };
    expect(Object.keys(file.merged).length).toBe(20);
  });

  test('a just-merged PR the snapshot still lists as open answers from main, not the stale snapshot', () => {
    const root = tmp(); const calls: number[] = [];
    const r = createLandedReader({ stateRoot: root, policy: POLICY, openNumbers: () => new Set([42]), mainIndex: () => indexOf([42]), ghRead: n => { calls.push(n); return merged(n, indexOf([42]).merges.get(n)!.sha); } });
    expect(r.landedPr(42)?.state).toBe('MERGED');
    expect(calls).toEqual([42]);
  });
});

describe('fallbacks stay bounded', () => {
  test('git unreadable → budgeted GitHub reads · a «not merged» answer is not asked again until negative_ttl passes (then once)', () => {
    const root = tmp(); const calls: number[] = []; let t = 0;
    const mk = () => createLandedReader({ stateRoot: root, policy: POLICY, now: () => t, openNumbers: () => null, mainIndex: () => null,
      ghRead: n => { calls.push(n); return null; } });
    let r = mk();
    for (let n = 1; n <= 12; n++) r.landedPr(n);
    expect(calls.length).toBe(5);
    r = mk(); r.landedPr(1); r.landedPr(2);
    expect(calls.length).toBe(5); // negative cache
    t = POLICY.negativeTtlSec * 1000 + 1;
    r = mk(); r.landedPr(1);
    expect(calls.length).toBe(6); // expired → one refresh
  });
  test('a PR older than the local history asks GitHub (budgeted) · a cached fact whose merge sha disagrees with main is re-read', () => {
    const root = tmp(); const calls: number[] = [];
    const r = createLandedReader({ stateRoot: root, policy: POLICY, openNumbers: () => new Set(), mainIndex: () => indexOf([600], 500), ghRead: n => { calls.push(n); return merged(n, indexOf([600]).merges.get(n)?.sha ?? 'd'.repeat(40)); } });
    expect(r.landedPr(10)?.state).toBe('MERGED'); // older than history
    expect(r.landedPr(700)).toBeNull();            // inside history, not on main → 0 calls
    writeFileSync(landedFactsPath(root), JSON.stringify({ v: 1, merged: { 600: merged(600, 'e'.repeat(40)) }, notMerged: {} }));
    expect(r.landedPr(600)?.mergeSha).toBe(indexOf([600]).merges.get(600)!.sha);
    expect(calls).toEqual([10, 600]);
  });
  test('the budget re-arms per window for a long-lived holder', () => {
    const root = tmp(); const calls: number[] = []; let t = 0;
    const r = createLandedReader({ stateRoot: root, policy: POLICY, now: () => t, openNumbers: () => null, mainIndex: () => null, ghRead: n => { calls.push(n); return merged(n); } });
    for (let n = 1; n <= 10; n++) r.landedPr(n);
    expect(calls.length).toBe(5);
    t = POLICY.budgetWindowSec * 1000;
    for (let n = 6; n <= 10; n++) r.landedPr(n);
    expect(calls.length).toBe(10);
  });
});

describe('git: landed detection from the local origin/main', () => {
  test('squash subjects «(#N)» index the merges · a revert names its own PR · the memo re-reads only when the tip moves', () => {
    const repo = tmp();
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    g('init', '-q', '-b', 'main');
    for (const s of ['feat: a (#101)', 'chore: no number', 'Revert "feat: a (#101)" (#105)', 'fix: b (#103)']) g('commit', '-q', '--allow-empty', '-m', s);
    let logs = 0;
    const run: GitRun = args => { if (args[0] === 'log') logs++; return g(...args); };
    expect([...readMainMergedIndex(run, 'main', 2)!.merges.keys()].sort()).toEqual([103, 105]); logs = 0; // -n window: the newest 2 commits only
    const idx = readMainMergedIndex(run, 'main')!;
    expect([...idx.merges.keys()].sort()).toEqual([101, 103, 105]);
    expect(idx.oldestPr).toBe(101);
    const memo = memoMainMergedIndex(run, 'main');
    memo(); memo();
    expect(logs).toBe(2); // 1 direct + 1 memo (second memo call: same tip)
    g('commit', '-q', '--allow-empty', '-m', 'feat: c (#110)');
    expect(memo()!.merges.has(110)).toBe(true);
    expect(logs).toBe(3);
    expect(readMainMergedIndex(() => ({ status: 128, stdout: '' }))).toBeNull();
  });
});

describe('real-size repo (#47923 r1 must: the main log is > 1 MiB → default spawnSync buffer ENOBUFS → silent null)', () => {
  // 25 000 squash commits with ~150-byte subjects ≈ 5 MB of log (12-18 repo.git: 7 151 commits = 1.31 MB).
  const N = 25_000;
  const repo = tmp();
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  const pad = 'x'.repeat(100);
  let stream = '';
  for (let i = 1; i <= N; i++) {
    const msg = `feat(area): change ${i} ${pad} (#${10_000 + i})`;
    stream += `commit refs/heads/main\ncommitter t <t@t> ${1_700_000_000 + i} +0900\ndata ${Buffer.byteLength(msg)}\n${msg}\n${i > 1 ? '' : ''}\n`;
  }
  // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
  const fi = spawnSync('git', ['-C', repo, 'fast-import', '--quiet'], { input: stream, env, maxBuffer: 64 * 1024 * 1024 });
  const git = gitAt(repo);

  test('the fixture log is > 1 MiB and the default spawnSync buffer fails on it (the r1 failure, reproduced)', () => {
    expect(fi.status).toBe(0);
    const big = spawnSync('git', ['-C', repo, 'log', 'main', '--format=%H%x09%cI%x09%s'], { encoding: 'utf8' });
    expect(big.status).toBeNull();
    expect(String(big.error)).toContain('ENOBUFS');
  });

  test('gitAt reads it · the index is bounded by main_log_max_commits · older PRs fall outside (oldestPr)', () => {
    const full = readMainMergedIndex(git, 'main', 30_000)!;
    expect(full.merges.size).toBe(N);
    const win = readMainMergedIndex(git, 'main', 20_000)!;
    expect(win.merges.size).toBe(20_000);
    expect(win.oldestPr).toBe(10_000 + N - 20_000 + 1);
  });

  test('persisted + incremental: a later run reads only <savedTip>..<tip> · a failure warns (never a silent null)', () => {
    const root = tmp(); const file = mainMergedIndexPath(root);
    const ranges: string[] = [];
    const spy: GitRun = args => { if (args[0] === 'log') { const a = args.filter(x => x !== '--first-parent'); ranges.push(a[1] === '-n' ? a[3]! : a[1]!); }; return git(args); };
    // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
    expect(memoMainMergedIndex(spy, { ref: 'main', maxCommits: 20_000, file })()!.merges.size).toBe(20_000);
    spawnSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'fix: late (#99999)'], { env });
    // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
    const next = memoMainMergedIndex(spy, { ref: 'main', maxCommits: 20_000, file })()!;
    expect(next.merges.has(99_999)).toBe(true);
    expect(next.merges.size).toBe(20_001);
    expect(ranges).toEqual(['main', expect.stringMatching(/^[0-9a-f]{40}\.\.[0-9a-f]{40}$/)]);
    const warns: string[] = [];
    expect(memoMainMergedIndex(() => ({ status: null, stdout: '', error: new Error('spawnSync git ENOBUFS') }), { warn: w => warns.push(w) })()).toBeNull();
    expect(warns[0]).toContain('ENOBUFS');
  });

  test('a land reader over the real-size repo answers merged from git (0 gh) for a PR inside the window', () => {
    const root = tmp(); const calls: number[] = [];
    const r = createLandedReader({ stateRoot: root, policy: POLICY, openNumbers: () => new Set(), mainIndex: memoMainMergedIndex(git, { ref: 'main', file: mainMergedIndexPath(root) }),
      ghRead: n => { calls.push(n); return merged(n); } });
    for (let n = 40_000; n < 40_128; n++) r.landedPr(n); // 128 PRs not on main (newer than the window start) → 0 gh
    expect(calls).toEqual([]);
    expect(r.stats()).toMatchObject({ localNotOnMain: 128, gitUnreadable: 0 });
  });
});

describe('incremental index correctness (#47923 r1b must ① ②)', () => {
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const setup = () => {
    const repo = tmp();
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env });
    g('init', '-q', '-b', 'main');
    const commit = (m: string) => { g('commit', '-q', '--allow-empty', '-m', m); return g('rev-parse', 'HEAD').stdout.trim(); };
    return { repo, commit, git: gitAt(repo) };
  };

  test('① a range longer than the window is never cut: the oldest new commit stays indexed (full rebuild)', () => {
    const { commit, git } = setup(); const root = tmp(); const file = mainMergedIndexPath(root);
    commit('a (#1)'); commit('b (#2)');
    // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
    expect(memoMainMergedIndex(git, { ref: 'main', maxCommits: 3, file })()!.merges.size).toBe(2);
    const firstNew = commit('c (#3)'); commit('d (#4)'); commit('e (#5)'); commit('f (#6)'); // 4 new > window 3
    const warns: string[] = [];
    // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
    const idx = memoMainMergedIndex(git, { ref: 'main', maxCommits: 3, file, warn: w => warns.push(w) })()!;
    expect(warns.join(' ')).toContain('full read');
    // the bounded rebuild holds the newest 3 · #3 is outside it → oldestPr says so (GitHub, budgeted) — never «not merged»
    expect([...idx.merges.keys()].sort()).toEqual([4, 5, 6]);
    expect(idx.oldestPr).toBe(4);
    const r = createLandedReader({ stateRoot: root, policy: POLICY, openNumbers: () => new Set(), mainIndex: () => idx, ghRead: n => merged(n, firstNew) });
    expect(r.landedPr(3)?.mergeSha).toBe(firstNew);
    expect(r.stats()).toMatchObject({ localNotOnMain: 0, gh: 1 });
    // a range inside the window stays incremental and complete
    const within = commit('g (#7)');
    // 출처: #47923 — proof-scene fixture value (graphs/policies/land-gh-reads.yaml shape)
    const next = memoMainMergedIndex(git, { ref: 'main', maxCommits: 3, file })()!;
    expect(next.merges.get(7)?.sha).toBe(within);
    expect([...next.merges.keys()].sort()).toEqual([4, 5, 6, 7]);
  });

  test('② two commits titled (#N) — full read and incremental both keep the NEWEST sha', () => {
    const { commit, git } = setup(); const root = tmp(); const file = mainMergedIndexPath(root);
    commit('base (#1)');
    memoMainMergedIndex(git, { ref: 'main', file })();
    const older = commit('fix: x (#9)'); const newer = commit('fix: x again (#9)');
    const inc = memoMainMergedIndex(git, { ref: 'main', file })()!;
    expect(inc.merges.get(9)?.sha).toBe(newer);
    expect(inc.merges.get(9)?.sha).not.toBe(older);
    expect(readMainMergedIndex(git, 'main')!.merges.get(9)?.sha).toBe(newer);
  });
});

test('an unreadable git (non-repo cwd) is spawned once per retry window and warned once — no spawn per landed read', () => {
  let spawns = 0; let t = 0; const warns: string[] = [];
  const idx = memoMainMergedIndex(() => { spawns++; return { status: 128, stdout: '', error: undefined }; }, { warn: w => warns.push(w), retryAfterMs: 300_000, now: () => t });
  for (let i = 0; i < 50; i++) expect(idx()).toBeNull();
  expect([spawns, warns.length]).toEqual([1, 1]);
  t = 300_000;
  idx();
  expect(spawns).toBe(2);
});

test('main index reads first-parent squashes only — a branch commit ending (#n) inside a merge is not PR #n merged', () => {
  const repo = mkdtempSync(join(tmpdir(), 'landed-first-parent-'));
  try {
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { env, encoding: 'utf8' });
    g('init', '-q', '-b', 'main'); g('commit', '-q', '--allow-empty', '-m', 'base (#1)');
    g('checkout', '-q', '-b', 'side'); g('commit', '-q', '--allow-empty', '-m', 'inner work (#42)');
    g('checkout', '-q', 'main'); g('merge', '-q', '--no-ff', '-m', 'land side (#2)', 'side');
    const git: GitRun = args => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const idx = readMainMergedIndex(git, 'main')!;
    expect(idx.merges.has(2)).toBe(true);
    expect(idx.merges.has(42)).toBe(false);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
