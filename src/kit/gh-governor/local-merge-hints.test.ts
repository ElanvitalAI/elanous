// HEAD-MOVE-LOCAL-MERGE-HINTS: with GraphQL refused, merge state comes from the synced local refs — conflict, clean and a moved head.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ghGovernorPolicyPath, governorHome, parseGhGovernorPolicy } from './index.js';
import { localGitLatestPath, localMarks, readOpenPrSnapshot, sleepSync } from './open-pr-snapshot.js';
import { resolveLandPrNow } from '../../cli/land-graph-cli.js';

const NO_DEADLINE = { timeoutMs: Number.MAX_SAFE_INTEGER };

test('an unreadable merge-tree is neither clean nor conflicting', () => {
  const head = 'a'.repeat(40);
  const git = (_repo: string, args: readonly string[]) => args[0] === 'rev-parse'   // one PR: its ref is read by name
    ? { status: 0, stdout: `${head}\n`, stderr: '' }
    : { status: 1, stdout: '', stderr: 'fatal: cannot read tree' };
  const { hints, unread } = localMarks({ repo: 'unused', git }, [{ number: 1, headRefOid: head }], 'origin/main', 'refs/pr', NO_DEADLINE);
  expect([hints.size, unread]).toEqual([0, [1]]);
});

test('a local merge-tree conflict is CONFLICTING, a clean tree MERGEABLE, a head that moved gets no hint', () => {
  const repo = mkdtempSync(join(tmpdir(), 'local-merge-hints-'));
  try {
    const git = (...a: string[]) => { const r = Bun.spawnSync(['git', ...a], { cwd: repo }); if (r.exitCode) throw Error(r.stderr.toString()); return r.stdout.toString().trim(); };
    const put = (f: string, t: string) => { writeFileSync(join(repo, f), t); git('add', '.'); git('commit', '-qm', f); return git('rev-parse', 'HEAD'); };
    git('init', '-qb', 'main'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'SimKit');
    const base = put('a.ts', 'export const a = 0\n');
    const conflicting = (() => { git('checkout', '-q', '--detach', base); return put('a.ts', 'export const a = 1\n'); })();
    const clean = (() => { git('checkout', '-q', '--detach', base); return put('b.ts', 'export const b = 1\n'); })();
    git('checkout', '-q', 'main'); const main = put('a.ts', 'export const a = 2\n');
    git('update-ref', 'refs/remotes/origin/main', main);
    git('update-ref', 'refs/remotes/origin/pr/1', conflicting);
    git('update-ref', 'refs/remotes/origin/pr/2', clean);
    git('update-ref', 'refs/remotes/origin/pr/3', clean);
    const { hints, absent } = localMarks({ repo }, [
      { number: 1, headRefOid: conflicting }, { number: 2, headRefOid: clean }, { number: 3, headRefOid: conflicting }, { number: 4, headRefOid: clean },
    ], main, 'refs/remotes/origin/pr', NO_DEADLINE);
    expect(hints.get(1)).toEqual({ mergeable: 'CONFLICTING' });
    expect(hints.get(2)).toEqual({ mergeable: 'MERGEABLE' });
    expect(hints.has(3)).toBe(false);   // the local ref is not the listed head
    expect(hints.has(4)).toBe(false);   // no local ref
    expect(absent).toEqual([3, 4]);
    const late = localMarks({ repo }, [{ number: 1, headRefOid: conflicting }, { number: 4, headRefOid: clean }], main, 'refs/remotes/origin/pr', NO_DEADLINE, 0);
    expect([late.hints.size, late.absent]).toEqual([0, [4]]);   // no time left: not read, and GitHub is not asked either
    // the real snapshot reader, GraphQL refused: the state the sync keeps names the repository, the caller does not
    const root = join(repo, 'state'), T = { slug: 'acme/widget' }, now = Date.now(); mkdirSync(governorHome(root), { recursive: true });
    const synced = (at: number) => writeFileSync(localGitLatestPath(root, T), JSON.stringify({ v: 1, slug: T.slug, repo, mainRef: 'refs/remotes/origin/main', mainSha: main,
      prRefPrefix: 'refs/remotes/origin/pr', prHeads: { 1: conflicting, 2: clean }, lastOkAt: at, lastTryAt: at, lastError: null, lastFailure: null, refreshes: 1, failures: 0 }));
    const run = (args: string[]) => args[0] === 'pr'
      ? { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify([{ number: 1, headRefOid: conflicting, files: [{ path: 'a.ts' }] }, { number: 2, headRefOid: clean, files: [{ path: 'b.ts' }] }]) }
      : { ok: false, exitCode: 1, stdout: '', stderr: 'API rate limit exceeded' };
    const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
    const read = (at: number) => readOpenPrSnapshot(T, { stateRoot: root, now: () => at, policy, run, sleep: sleepSync, mergeHints: true }).prs.map(p => [p.number, p.mergeable]);
    synced(now); expect(read(now)).toEqual([[1, 'CONFLICTING'], [2, 'MERGEABLE']]);
    const row = { number: 1, headRefOid: conflicting, baseRefName: 'main', isDraft: false, state: 'OPEN', title: 'sim', files: [{ path: 'a.ts' }], mergeable: 'MERGEABLE' };
    const lookup = () => resolveLandPrNow(1, { repo: { root: repo, slug: T.slug }, stateRoot: root, now: () => now, policy, snapshot: { fetchedAt: now, prs: [row] } });
    expect(lookup()?.headMove).toBe('CONFLICTING'); // never reuse the stale clean hint
    git('update-ref', 'refs/remotes/origin/pr/1', clean);
    const moved = lookup();
    expect(moved?.head).toBe(clean);
    expect(moved?.mergeableNow).toBe(true); // compute against the new head, not the snapshot
    expect(read(now + 86_400_000)).toEqual([[1, undefined], [2, undefined]]);   // a sync a day old answers nothing
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
