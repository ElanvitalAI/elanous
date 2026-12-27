import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { changedSince, commitsOf } from './commits-of.js';

test('the answer for every commit is that of git, and git is started once', () => {
  const repo = mkdtempSync(join(tmpdir(), 'commits-of-'));
  try {
    const git = gitAt(repo), run = (...a: string[]): string => { const r = git([...SMART_MERGE_IDENTITY, ...a]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const commit = (name: string): string => { run('commit', '-q', '--allow-empty', '-m', name); return run('rev-parse', 'HEAD'); };
    run('init', '-q', '-b', 'main'); const first = commit('one'); run('checkout', '-q', '-b', 'side'); const merged = commit('two'); const beside = commit('not merged'); run('checkout', '-q', 'main'); commit('three');
    run('merge', '-q', '--no-ff', '-m', 'four', merged); const main = run('rev-parse', 'HEAD'); const later = commit('after main');
    const begun: string[] = [], counted: GitRun = (args, opts) => { begun.push(args[0]!); return git(args, opts); }, on = commitsOf(counted, main), names = [first, merged, beside, main, later, 'f'.repeat(40)];
    expect(names.map(on)).toEqual(names.map(c => git(['merge-base', '--is-ancestor', c, main]).status === 0)); expect(names.map(on)).toEqual([true, true, false, true, false, false]); expect(begun).toEqual(['rev-list']);
    expect([on(first.slice(0, 12)), on(beside.slice(0, 12)), begun.length]).toEqual([true, false, 3]);
    const blind = commitsOf((args, opts) => args[0] === 'rev-list' ? { status: 128, stdout: '', stderr: 'x' } : git(args, opts), main); expect([blind(merged), blind(beside)]).toEqual([true, false]);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('the files changed since many commits come from two starts of git, are those of `git diff`, and a commit that is not here spoils no other', () => {
  const repo = mkdtempSync(join(tmpdir(), 'changed-since-'));
  try {
    const git = gitAt(repo), run = (...a: string[]): string => { const r = git([...SMART_MERGE_IDENTITY, ...a]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const commit = (file: string, text: string): string => { writeFileSync(join(repo, file), text); run('add', '-A'); run('commit', '-q', '-m', file); return run('rev-parse', 'HEAD'); };
    run('init', '-q', '-b', 'main'); const one = commit('a.ts', '1'), two = commit('이름 b.ts', '1'), three = commit('a.ts', '2'); run('commit', '-q', '--allow-empty', '-m', 'same files'); const main = run('rev-parse', 'HEAD');
    const begun: string[] = [], counted: GitRun = (args, opts) => { begun.push(args[0]!); return git(args, opts); }, got = changedSince(counted, [one, 'f'.repeat(40), two, three, main, 'short'], main);
    expect([...got].map(([c, files]) => [c, [...files].sort()])).toEqual([[one, ['a.ts', '이름 b.ts']], [two, ['a.ts']]]); expect(begun).toEqual(['cat-file', 'diff-tree']);
    expect(changedSince(counted, [one], main).size).toBe(0);   // one commit is asked by itself
    expect(changedSince(() => ({ status: 128, stdout: '', stderr: 'x' }), [one, two], main).size).toBe(0);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
