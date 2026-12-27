import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { signingCache } from '../kit/pr-facts/sign-cache.js';
import { factsOfLanding, landingFilesReader, readLandingFiles, readMetaPr } from '../kit/pr-facts/meta-batch.js';
import { collectPrFacts, type CollectorDeps, type PrMeta } from './collector.js';
import { judgeCell } from './done-when.js';

function withRepo(fn: (ctx: { root: string; repo: string; git: (...a: string[]) => string }) => void) {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'landing-files-'));
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  try { fn({ root, repo, git }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('readLandingFiles reads commit^1..commit and returns null on missing parent, bad sha, or git failure', () => {
  withRepo(({ repo, git }) => {
    writeFileSync(join(repo, 'root.txt'), 'root\n');
    git('add', '.');
    git('commit', '-qm', 'root');
    const rootCommit = git('rev-parse', 'HEAD');

    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'second');
    const secondCommit = git('rev-parse', 'HEAD');

    const runGit = gitAt(repo);
    expect(readLandingFiles(runGit, secondCommit)).toEqual(['src/a.ts']);
    expect(readLandingFiles(runGit, rootCommit)).toBeNull();
    expect(readLandingFiles(runGit, '0'.repeat(40))).toBeNull();
    expect(readLandingFiles(runGit, 'not-a-sha')).toBeNull();
    expect(readLandingFiles(() => { throw new Error('timeout'); }, secondCommit)).toBeNull();
  });
});

test('collector refreshes stale pr-meta, pr-facts, and sign-cache rows once and keeps unreadable PR-page lists', () => {
  withRepo(({ root, repo, git }) => {
    mkdirSync(join(repo, 'src', 'secret'), { recursive: true });
    writeFileSync(join(repo, 'src', 'secret', 'old.ts'), 'export const s = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'prior');

    writeFileSync(join(repo, 'src', 'clean.ts'), 'export const c = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'land clean');
    const cleanLanding = git('rev-parse', 'HEAD');

    writeFileSync(join(repo, 'src', 'secret', 'new-secret.ts'), 'export const k = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'land secret');
    const secretLanding = git('rev-parse', 'HEAD');

    const cacheDir = join(root, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    const metaFile = join(cacheDir, 'pr-meta.json');
    const merged = new Map<number, string>([[101, cleanLanding], [102, secretLanding], [103, 'f'.repeat(40)]]);
    const prPageOld: PrMeta = { head: cleanLanding, files: ['src/secret/old.ts', 'src/clean.ts'], title: 'CELL-1', body: '칸: CELL-1', headRef: 'b1' };
    const prPageSens: PrMeta = { head: secretLanding, files: ['src/secret/new-secret.ts'], title: 'CELL-2', body: '칸: CELL-2', headRef: 'b2' };
    const prPageUnread: PrMeta = { head: 'f'.repeat(40), files: ['src/clean.ts'], title: 'CELL-3', body: '칸: CELL-3', headRef: 'b3' };
    writeFileSync(metaFile, JSON.stringify({ 101: prPageOld, 102: prPageSens, 103: prPageUnread }));

    let reads = 0;
    const runGit = gitAt(repo);
    const cache = signingCache(root, () => 'g1', () => {}, { file: join(cacheDir, 'sign-cache.json'), epoch: () => 'e', inactiveRefreshTicks: 100 });
    const baseDeps = (over: Partial<CollectorDeps> = {}): CollectorDeps => ({
      merged,
      landedHead: pr => merged.get(pr) ?? null,
      mergedHead: pr => merged.get(pr) ?? null,
      cacheDir,
      signingCache: cache,
      cells: [{ id: 'CELL-1' }, { id: 'CELL-2' }, { id: 'CELL-3' }],
      prMeta: pr => (pr === 101 ? prPageOld : pr === 102 ? prPageSens : prPageUnread),
      receipt: (_pr, h) => ({ head: h, dir: 'r', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }),
      security: () => [],
      landingFiles: (_pr, commit) => { reads++; return readLandingFiles(runGit, commit); },
      ...over,
    });

    const first = collectPrFacts([101, 102, 103], baseDeps());
    expect(first.get(101)?.files).toEqual(['src/clean.ts']);
    expect(first.get(101)?.filesLanding).toBe(cleanLanding);
    expect(first.get(102)?.files).toEqual(['src/secret/new-secret.ts']);
    expect(first.get(103)?.files).toEqual(['src/clean.ts']);
    expect(first.get(103)?.landingFilesUnread).toBe(true);
    expect(reads).toBe(3);

    // Second pass: 101 and 102 are already stamped in pr-meta.json & sign-cache.json, so only unreadable 103 is retried.
    const second = collectPrFacts([101, 102, 103], baseDeps());
    expect(second.get(101)?.files).toEqual(['src/clean.ts']);
    expect(reads).toBe(4); // only 103 retried, 101 and 102 read once

    const savedMeta = { 101: readMetaPr(metaFile, 101), 103: readMetaPr(metaFile, 103) };
    expect(savedMeta[101]?.files).toEqual(['src/clean.ts']);
    expect(savedMeta[101]?.filesLanding).toBe(cleanLanding);
    expect(savedMeta[103]?.files).toEqual(['src/clean.ts']);
    expect(savedMeta[103]?.filesLanding).toBeUndefined();

    expect(judgeCell({ id: 'CELL-1', status: 'yellow', evidence: '#101' }, first).kind).toBe('sign');
    expect(judgeCell({ id: 'CELL-2', status: 'yellow', evidence: '#102' }, first).kind).toBe('security');
    const vUnread = judgeCell({ id: 'CELL-3', status: 'yellow', evidence: '#103' }, first);
    expect(vUnread.kind).toBe('security'); // an ordinary PR page is no proof of what landed
    expect(vUnread.why).toContain('#103 landing files unreadable');
  });
});

test('after some single reads all landings are read in one call, and a missing one is still read by itself', () => {
  withRepo(({ repo, git }) => {
    const commits: string[] = [];
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(repo, `file ${i} é.ts`), `${i}\n`);
      if (i === 5) git('mv', 'file 0 é.ts', 'moved.ts');
      git('add', '.'); git('commit', '-qm', `land ${i}`); commits.push(git('rev-parse', 'HEAD'));
    }
    const calls: string[] = [], run = gitAt(repo), wanted = commits.slice(1, 6);
    const read = landingFilesReader((args, opts) => { calls.push(args[0]!); return run(args, opts); }, () => wanted, 2);
    expect(wanted.map((c, i) => read(i, c))).toEqual(wanted.map(c => readLandingFiles(run, c)));
    expect(calls).toEqual(['diff', 'diff', 'log']);
    expect([...read(5, commits[5]!)!].sort()).toEqual(['file 0 é.ts', 'file 5 é.ts', 'moved.ts']);
    expect(read(9, '0'.repeat(40))).toBeNull();
    // One commit that is not there ends the one call; the others are then read one by one.
    const broken = landingFilesReader((args, opts) => run(args, opts), () => [...wanted, 'e'.repeat(40)], 0);
    expect(broken(0, commits[1]!)).toEqual(['file 1 é.ts']);
  });
});

test('facts made before the landing was read stay only when both lists hold the same files', () => {
  const landing = 'a'.repeat(40), facts = { files: ['b.ts', 'a.ts'] as readonly string[], receipt: 'kept' };
  expect(factsOfLanding(facts, landing, () => ['a.ts', 'b.ts'])).toEqual({ files: ['a.ts', 'b.ts'], receipt: 'kept', filesLanding: landing } as never);
  expect(factsOfLanding(facts, landing, () => ['a.ts', 'b.ts', 'src/secret/key.ts'])).toBeUndefined();
  expect(factsOfLanding(facts, landing, () => ['a.ts', 'c.ts'])).toBeUndefined();
  expect(factsOfLanding(facts, landing, () => null)).toBeUndefined();
  expect(factsOfLanding({ ...facts, landingFilesUnread: true }, landing, () => ['a.ts', 'b.ts'])).toBeUndefined();
  expect(factsOfLanding({ ...facts, filesLanding: landing }, landing, () => { throw new Error('asked again'); })).toBeTruthy();
});

test('guarded PR-page path refuses a main receipt without reading main; an individual receipt still verifies the landing', () => {
  const head = 'a'.repeat(40);
  let reads = 0;
  const base: CollectorDeps = {
    merged: new Map([[101, head]]), landedHead: () => head,
    prMeta: () => ({ head, files: ['src/auth/token.ts'], title: 'CELL-1', body: '칸: CELL-1' }),
    cells: [{ id: 'CELL-1' }], security: () => [], securityPostLand: () => true,
    landingFiles: () => { reads++; return ['src/ordinary.ts']; },
    receipt: () => ({ head, pr: 101, measuredOn: head, servers: ['one', 'two'], tests: ['src/ordinary.test.ts'],
      dir: 'r', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }),
  };
  const cell = { id: 'CELL-1', status: 'yellow', evidence: '#101' };
  const guarded = collectPrFacts([101], base);
  expect(reads).toBe(0);
  expect(judgeCell(cell, guarded).kind).toBe('missing');
  expect(judgeCell(cell, guarded).why).toContain('main-receipt-security-path');
  const individual = collectPrFacts([101], { ...base, receipt: () => ({ head, dir: 'r', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }) });
  expect(reads).toBe(1);
  expect(individual.get(101)?.files).toEqual(['src/ordinary.ts']);
  expect(judgeCell(cell, individual).kind).toBe('sign');
});
