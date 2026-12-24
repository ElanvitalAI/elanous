import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultLocalGitRunner, localGitLatestPath, readOpenPrSnapshot, type LocalGitRunner, type SnapshotTarget } from './open-pr-snapshot.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from './index.js';

const base = mkdtempSync(join(tmpdir(), 'lazy-one-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const here = (repo: string, sha: string): boolean => spawnSync('git', ['-C', repo, 'cat-file', '-e', sha], { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }).status === 0;
const objects = (repo: string): number => { const n = Object.fromEntries(git(repo, 'count-objects', '-v').split('\n').map(l => l.split(': '))) as Record<string, string>; return Number(n.count) + Number(n['in-pack']); };

/** A partial clone with 40 commits, and a head on origin that came after it. */
function world(name: string): { repo: string; head: string } {
  const origin = join(base, name, 'origin'), repo = join(base, name, 'hq.git');
  mkdirSync(origin, { recursive: true }); git(origin, 'init', '-q', '-b', 'main');
  for (const k of ['uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant']) git(origin, 'config', k, 'true');
  for (let i = 0; i < 40; i++) { writeFileSync(join(origin, `f${i}.txt`), `${i}\n`); git(origin, 'add', '.'); git(origin, 'commit', '-qm', `c${i}`); }
  git(base, 'clone', '-q', '--bare', '--filter=blob:none', `file://${origin}`, repo);
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'refs/heads/main');
  git(origin, 'checkout', '-qb', 'pr'); writeFileSync(join(origin, 'new.txt'), 'new\n'); git(origin, 'add', '.'); git(origin, 'commit', '-qm', 'pr');
  return { repo, head: git(origin, 'rev-parse', 'HEAD') };
}
const NOW = Date.parse('2026-12-24T04:00:00Z'), T: SnapshotTarget = { slug: 'o/r' };
const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));

test('LAZY-FETCH-ONE-COMMIT: the name list of a head that is not here says so, and downloads nothing', () => {
  const { repo, head } = world('absent');
  const before = objects(repo), r = defaultLocalGitRunner(repo, ['diff', '--name-only', '--no-renames', `refs/remotes/origin/main...${head}`], 20_000);
  expect(r.status).not.toBe(0);
  expect([here(repo, head), objects(repo)]).toEqual([false, before]);
});

/** The open PR list of a repository that lacks the head; GitHub would answer «from-github.txt». */
function list(name: string, runner: LocalGitRunner): { files: unknown; added: number; fetches: number; asked: string[] } {
  const { repo, head } = world(name), root = join(base, name, 'state'), before = objects(repo), asked: string[] = []; let fetches = 0;
  mkdirSync(join(root, 'gh-governor'), { recursive: true });
  writeFileSync(localGitLatestPath(root, T), JSON.stringify({ v: 1, slug: T.slug, repo, mainRef: 'refs/remotes/origin/main', mainSha: 'e'.repeat(40),
    prRefPrefix: 'refs/remotes/origin/pr', prHeads: {}, lastOkAt: NOW, lastTryAt: NOW, lastError: null, refreshes: 1, failures: 0 }));
  const answer = (args: string[]): string => {
    asked.push(args.slice(0, 2).join(' '));
    if (args[0] === 'pr') return JSON.stringify([{ number: 1, headRefOid: head, baseRefName: 'main' }]);
    return JSON.stringify({ data: { repository: { p1: { headRefOid: head, files: { pageInfo: { hasNextPage: false }, nodes: [{ path: 'from-github.txt' }] } } } } });
  };
  const got = readOpenPrSnapshot(T, { stateRoot: root, policy, now: () => NOW, sleep: () => {}, run: args => ({ ok: true, exitCode: 0, stdout: answer(args), stderr: '' }),
    git: (cwd, args, ms) => { if (args[0] === 'fetch') fetches++; return runner(cwd, args, ms); } });
  return { files: got.prs[0]?.files, added: objects(repo) - before, fetches, asked };
}

test('the open PR list asks for that one head once, and brings only what is new (git by itself brings the history again)', () => {
  const now = list('now', defaultLocalGitRunner);
  expect(now).toEqual({ files: [{ path: 'new.txt' }], added: 3, fetches: 1, asked: ['pr list'] });   // the commit, its tree and its one new file
  const old = list('old', (cwd, args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; });
  expect(old.files).toEqual(now.files);
  expect(old.added).toBe(82);   // 41 commits and their trees
});

test('a head that cannot be fetched, or cannot be read after the fetch, is answered by GitHub after one try', () => {
  const failed = { status: 128, stdout: '', stderr: 'fatal: could not read from remote' };
  const refused = list('refused', (cwd, args, ms) => args[0] === 'fetch' ? failed : defaultLocalGitRunner(cwd, args, ms));
  const empty = list('empty', (cwd, args, ms) => args[0] === 'fetch' ? { status: 0, stdout: '', stderr: '' } : defaultLocalGitRunner(cwd, args, ms));
  for (const r of [refused, empty]) expect(r).toEqual({ files: [{ path: 'from-github.txt' }], added: 0, fetches: 1, asked: ['pr list', 'api graphql'] });
});
