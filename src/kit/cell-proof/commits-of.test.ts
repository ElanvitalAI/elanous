import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { changedAmong, commitsOf } from './commits-of.js';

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

test('the named files that changed since many commits come from one start of git and are those of `git diff`; what git cannot say is left out', () => {
  const repo = mkdtempSync(join(tmpdir(), 'changed-among-'));
  try {
    const git = gitAt(repo), run = (...a: string[]): string => { const r = git([...SMART_MERGE_IDENTITY, ...a]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const commit = (file: string, text: string): string => { writeFileSync(join(repo, file), text); run('add', '-A'); run('commit', '-q', '-m', file); return run('rev-parse', 'HEAD'); };
    run('init', '-q', '-b', 'main'); commit('same.ts', '1'); const one = commit('a.ts', '1'), two = commit('이름 b.ts', '1'), three = commit('a.ts', '2'), main = commit('이름 b.ts', '2');
    const begun: string[] = [], counted: GitRun = (args, opts) => { begun.push(args[0]!); return git(args, opts); };
    const needs = new Map([[one, new Set(['a.ts', 'same.ts'])], [two, new Set(['a.ts', '이름 b.ts', 'same.ts'])], [three, new Set(['a.ts'])], ['f'.repeat(40), new Set(['a.ts'])], [main, new Set(['a.ts'])], ['short', new Set(['a.ts'])]]);
    const got = changedAmong(counted, needs, main);
    expect([...got].map(([c, files]) => [c, [...files].sort()])).toEqual([[one, ['a.ts']], [two, ['a.ts', '이름 b.ts']], [three, []]]); expect(begun).toEqual(['cat-file']);
    for (const [from, files] of got) expect([...files].sort()).toEqual(run('-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', from, main).split('\n').filter(f => needs.get(from)!.has(f)).sort());
    // One name that either side does not hold: this commit is asked by itself.
    expect([...changedAmong(git, new Map([[one, new Set(['이름 b.ts'])], [two, new Set(['a.ts'])]]), main).keys()]).toEqual([two]);
    expect(changedAmong(() => ({ status: 128, stdout: '', stderr: 'x' }), needs, main).size).toBe(0);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
