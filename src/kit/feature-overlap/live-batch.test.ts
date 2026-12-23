// Contract tests for the batched PR commit-time reader (`commitTimesBatch`) — the shared
// two-subprocess shape (one `cat-file --batch-check` presence pass ⊕ one `git log --no-walk` time pass)
// that FED-SNAPSHOT-SINGLE-FLIGHT ④ made the PR loop's only commit-time path.
// Expected values are literals; the fake GitRunner counts subprocess calls.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cachedMergeTreeConflicts, commitTimesBatch, prHeadFiles, prHeadSymbols, type GitRunner } from './git.js';
import { snapshotPath } from '../gh-governor/open-pr-snapshot.js';
import { fileHeadFilesCache, prepareOverlapWalk } from './live.js';

const SHA = (c: string) => c.repeat(40);
const GIT_OPTS = { input: `${SHA('a')}\n${SHA('b')}\n${SHA('c')}\n`, noLazyFetch: true };

describe('feature-overlap commit-times batch (main contract)', () => {
  test('many PR heads → one cat-file presence pass ⊕ one log time pass; absent SHA stays out of the map', () => {
    const shas = [SHA('a'), SHA('b'), SHA('c')]; // c: not a commit here
    let calls = 0;
    const git: GitRunner = (cwd, args, timeoutMs, opts) => {
      calls++;
      expect(cwd).toBe('/tmp/any-repo');
      expect(timeoutMs).toBeGreaterThan(0);
      expect(opts?.noLazyFetch).toBe(true);
      if (args[0] === 'cat-file') {
        expect(args[1]).toBe('--batch-check=%(objectname) %(objecttype)');
        expect(opts?.input).toBe(GIT_OPTS.input);
        return { status: 0, out: `${SHA('a')} commit\n${SHA('b')} commit\n${SHA('c')} missing\n` };
      }
      expect(args[0]).toBe('log');
      expect(args[1]).toBe('--no-walk=unsorted');
      expect(args.slice(2)).toEqual(['--format=%H %ct', SHA('a'), SHA('b')]); // only present commits
      return { status: 0, out: `${SHA('a')} 1764600000\n${SHA('b')} 1764600061\n` };
    };
    const ms = commitTimesBatch(git, '/tmp/any-repo', shas, 30_000);
    expect(calls).toBe(2); // one presence ⊕ one time pass per chunk — never one git per PR
    expect([...ms.entries()]).toEqual([[SHA('a'), 1764600000000], [SHA('b'), 1764600061000]]);
  });
  test('unreadable git (status ≠ 0) → empty map (evidence unmeasured), one call; junk SHAs dropped before the call', () => {
    let calls = 0;
    const git: GitRunner = (_cwd, args) => { calls++; expect(args[0]).toBe('cat-file'); return { status: 128, out: '' }; };
    const ms = commitTimesBatch(git, '/tmp/any-repo', [SHA('d'), 'nothex', SHA('d')], 30_000);
    expect(calls).toBe(1); // presence pass failed → no time pass
    expect([...ms.entries()]).toEqual([]); // absent ≠ null-entry: the map omits it
  });
  test('a present non-commit object (e.g. blob) is not a commit time — no log pass', () => {
    let calls = 0;
    const git: GitRunner = (_cwd, args) => {
      calls++;
      if (args[0] === 'cat-file') return { status: 0, out: `${SHA('e')} blob\n` };
      return { status: 0, out: '' };
    };
    const ms = commitTimesBatch(git, '/tmp/any-repo', [SHA('e')], 30_000);
    expect(calls).toBe(1);
    expect([...ms.entries()]).toEqual([]);
  });
});

describe('TRAIN-MANAGER-HEAD-FILES — PR files keyed by head sha, not (main, head)', () => {
  const diffGit = (calls: string[][]): GitRunner => (_cwd, args) => { calls.push([...args]); return { status: 0, out: 'src/a.ts\nsrc/b.ts\n' }; };
  test('main moved, head unchanged → second build answers from the file · no second git diff', () => {
    const dir = mkdtempSync(join(tmpdir(), 'head-files-'));
    try {
      const path = join(dir, 'pr-head-files.json'); const calls: string[][] = [];
      const one = fileHeadFilesCache(path, 1_000, 60_000)!;
      expect(prHeadFiles(diffGit(calls), '/r', SHA('1'), SHA('a'), 5_000, one.cache)).toEqual(['src/a.ts', 'src/b.ts']);
      one.save();
      const two = fileHeadFilesCache(path, 2_000, 60_000)!; // a later tick · main is now SHA('2')
      expect(prHeadFiles(diffGit(calls), '/r', SHA('2'), SHA('a'), 5_000, two.cache)).toEqual(['src/a.ts', 'src/b.ts']);
      expect(calls.length).toBe(1);
      prHeadFiles(diffGit(calls), '/r', SHA('2'), SHA('b'), 5_000, two.cache);
      two.save();
      // a consumer over a smaller PR set never drops another's rows (merge on write)
      const three = fileHeadFilesCache(path, 3_000, 60_000)!;
      prHeadFiles(diffGit(calls), '/r', SHA('2'), SHA('c'), 5_000, three.cache); three.save();
      expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')) as object).sort()).toEqual([SHA('a'), SHA('b'), SHA('c')]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('past the TTL → miss (diffs again) · a failed diff is never cached · ttl 0 = no cache (pre-fix behaviour)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'head-files-'));
    try {
      const path = join(dir, 'pr-head-files.json'); const calls: string[][] = [];
      const one = fileHeadFilesCache(path, 1_000, 60_000)!;
      prHeadFiles(diffGit(calls), '/r', SHA('1'), SHA('a'), 5_000, one.cache); one.save();
      const late = fileHeadFilesCache(path, 1_000 + 60_000, 60_000)!;
      prHeadFiles(diffGit(calls), '/r', SHA('1'), SHA('a'), 5_000, late.cache);
      expect(calls.length).toBe(2);
      const failing: GitRunner = () => ({ status: 128, out: '' });
      const c = fileHeadFilesCache(path, 1_000, 60_000)!;
      expect(prHeadFiles(failing, '/r', SHA('1'), SHA('f'), 5_000, c.cache)).toBe(null);
      expect(c.cache.get(SHA('f'))).toBe(undefined);
      expect(fileHeadFilesCache(path, 1_000, 0)).toBe(null);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('a cold pass killed mid-way still leaves its flushed heads for the next tick', () => {
    const dir = mkdtempSync(join(tmpdir(), 'head-files-'));
    try {
      const path = join(dir, 'pr-head-files.json'); const calls: string[][] = [];
      const cold = fileHeadFilesCache(path, 1_000, 60_000)!;
      const heads = Array.from({ length: 30 }, (_, i) => i.toString(16).padStart(40, '0'));
      for (const h of heads) prHeadFiles(diffGit(calls), '/r', SHA('1'), h, 5_000, cold.cache); // no save(): the tick was killed
      const warm = fileHeadFilesCache(path, 2_000, 60_000)!;
      for (const h of heads) prHeadFiles(diffGit(calls), '/r', SHA('2'), h, 5_000, warm.cache);
      expect(calls.length).toBe(30 + 5); // 25 flushed · 5 lost with the kill
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('TRAIN-MANAGER-HEAD-SYMBOLS — changed symbols keyed by head sha', () => {
  test('main moved, head unchanged → cached (no merge-base, no diff -U0) · a failed read is not cached', () => {
    const dir = mkdtempSync(join(tmpdir(), 'head-syms-'));
    try {
      const path = join(dir, 'pr-head-symbols.json'); const calls: string[] = [];
      const git: GitRunner = (_cwd, args) => { calls.push(args[0]!); return args[0] === 'merge-base' ? { status: 0, out: `${SHA('9')}\n` } : { status: 0, out: '@@ -1 +1 @@ export function landNow(\n+x\n' }; };
      const one = fileHeadFilesCache(path, 1_000, 60_000)!;
      const a = prHeadSymbols(git, '/r', SHA('1'), SHA('a'), 5_000, one.cache);
      expect(a.cached).toBe(false); expect(calls).toEqual(['merge-base', 'diff']); one.save();
      const two = fileHeadFilesCache(path, 2_000, 60_000)!;
      const b = prHeadSymbols(git, '/r', SHA('2'), SHA('a'), 5_000, two.cache);
      expect(b).toEqual({ symbols: a.symbols, cached: true }); expect(calls.length).toBe(2);
      const failing: GitRunner = () => ({ status: 128, out: '' });
      expect(prHeadSymbols(failing, '/r', SHA('1'), SHA('f'), 5_000, two.cache)).toEqual({ symbols: null, cached: false });
      expect(two.cache.get(SHA('f'))).toBe(undefined);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('merge-tree per head pair: clean [] and conflict lists are cached · exit 128 is not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pair-tree-'));
    try {
      const path = join(dir, 'pr-pair-merge-tree.json'); let calls = 0;
      const git: GitRunner = (_c, args) => { calls++; return args.includes(SHA('c')) ? { status: 1, out: `${SHA('t')}\0src/x.ts\0\0` } : { status: 0, out: SHA('t') }; };
      const one = fileHeadFilesCache(path, 1_000, 60_000)!;
      expect(cachedMergeTreeConflicts(git, '/r', SHA('a'), SHA('b'), 5_000, one.cache)).toEqual([]);
      expect(cachedMergeTreeConflicts(git, '/r', SHA('a'), SHA('c'), 5_000, one.cache)).toEqual(['src/x.ts']);
      one.save();
      const two = fileHeadFilesCache(path, 2_000, 60_000)!;
      expect(cachedMergeTreeConflicts(git, '/r', SHA('a'), SHA('b'), 5_000, two.cache)).toEqual([]);
      expect(cachedMergeTreeConflicts(git, '/r', SHA('a'), SHA('c'), 5_000, two.cache)).toEqual(['src/x.ts']);
      expect(calls).toBe(2);
      const bad: GitRunner = () => ({ status: 128, out: '' });
      expect(cachedMergeTreeConflicts(bad, '/r', SHA('d'), SHA('e'), 5_000, two.cache)).toBe(null);
      expect(two.cache.get(`${SHA('d')}:${SHA('e')}`)).toBe(undefined);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('OVERLAP-READS-THE-LIST — the open-PR list names the files, git reads only what it cannot say', () => {
  const pr = (number: number, c: string, files: string[], changedFiles = files.length) =>
    ({ number, headRefOid: SHA(c), title: `p${number}`, body: '', state: 'OPEN', isDraft: false, changedFiles, files: files.map(path => ({ path })) });
  const walkOf = (o: Partial<Parameters<typeof prepareOverlapWalk>[0]>, root: string) => {
    const diffs: string[] = [];
    const git: GitRunner = (_cwd, args) => { if (args[0] === 'diff') { diffs.push(args.at(-1)!.slice(-1)); return { status: 0, out: 'src/from-git.ts\n' }; } return { status: 0, out: '' }; };
    const w = prepareOverlapWalk({ stateRoot: root, repo: root, slug: 'o/r', governorPolicy: null, fetch: false, git, ...o });
    return { files: w.cars.map(c => c.measure().files), diffs, said: w.finish([]).unmeasured.filter(u => u.startsWith('open PR list')) };
  };
  const inRoot = <T,>(f: (root: string) => T): T => { const root = mkdtempSync(join(tmpdir(), 'overlap-list-')); try { return f(root); } finally { rmSync(root, { recursive: true, force: true }); } };
  test('a head the list was read at needs no diff · a moved head and a cut list still ask git', () => inRoot(root => {
    const r = walkOf({ openPrs: [pr(1, 'a', ['src/b.ts', 'src/a.ts']), pr(2, 'b', ['src/old.ts']), pr(3, 'c', ['src/first.ts'], 140)],
      gitSnapshot: { mainSha: SHA('f'), prHeads: { 1: SHA('a'), 2: SHA('d'), 3: SHA('c') } } }, root);
    expect(r.files).toEqual([['src/a.ts', 'src/b.ts'], ['src/from-git.ts'], ['src/from-git.ts']]);
    expect(r.diffs).toEqual(['d', 'c']);
  }));
  test('a reader with a deadline takes the shared copy as it is and says how old it is', () => inRoot(root => {
    const now = Date.parse('2026-12-23T06:00:00.000Z'), at = now - 5 * 60_000;
    const file = snapshotPath(root, { slug: 'o/r', cwd: root });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ v: 1, fetchedAt: at, prs: [pr(1, 'a', ['src/a.ts'])] }));
    const r = walkOf({ onBudget: 'skip', nowMs: now, gitSnapshot: { mainSha: SHA('f'), prHeads: { 1: SHA('a') } } }, root);
    expect(r).toEqual({ files: [['src/a.ts']], diffs: [], said: ['open PR list as of 2026-12-23T05:55:00.000Z'] });
  }));
});
