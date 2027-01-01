// TOP-LEVEL-FILES — runs on every land through the ratchet preflight, and in a fleet body before it ships.
// 12-31: the top of the repository held 197 files, about 140 of them left behind by fleet bodies («<goal>.pr.md», «.evidence.md», command lists).
// Judged is only what the change itself adds, so main can never be red here. Since 2027-01-01 a new folder at the top is named too. The list beside this test names what pull requests
// that were open on that day still bring; it is not for new ones. A file that a tool looks for at the top goes into NEEDED with the tool.
import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { runGitCommand } from '../../src/git-fs/runner.js';
import openThatDay from './top-level-files.baseline.json';

const repo = resolve(import.meta.dir, '../..');
const NEEDED: readonly string[] = [];
// The list beside this test is for pull requests that were open on 12-31. It ends here: after this day such a pull request takes its
// files out like every other one, and the list and this line can go.
const LIST_ENDS = Date.parse('2027-01-08T00:00:00+09:00');

/** Names that are new at the top of the repository among the added paths: a file there, or the first folder of a path when the base
 *  has no such folder (2027-01-01: the check named files only, and main's top held `.scene-baseline-RBQR2J/`, `.play-baseline-DJ66OF/`
 *  and `.repair-read/` of fleet bodies). `known` = names a tool needs or the list allows; `atTheTop` = what the base has there. */
export const addedAtTheTop = (added: readonly string[], known: readonly string[], atTheTop: readonly string[] = []): string[] => {
  const have = new Set([...known, ...atTheTop].map(name => name.normalize('NFC')));
  const names = added.filter(Boolean).map(path => (path.includes('/') ? `${path.slice(0, path.indexOf('/'))}/` : path));
  return [...new Set(names)].filter(name => !have.has(name.replace(/\/$/u, '').normalize('NFC')));
};

test('a change adds no file and no folder at the top of the repository', () => {
  const git = (...args: string[]) => {
    const result = runGitCommand(repo, args);
    if (result.status !== 0) throw new Error(result.stderr || 'Cannot read what this change adds');
    return result.stdout;
  };
  const base = git('merge-base', process.env.ELANOUS_GATE_BASE_SHA || process.env.RATCHET_BASE_REF || 'origin/main', 'HEAD').trim();
  const added = git('diff', '--no-ext-diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', base, 'HEAD').split('\0');
  const atTheTop = git('ls-tree', '--name-only', '-z', base).split('\0').filter(Boolean);
  const listed = Date.now() < LIST_ENDS ? openThatDay : [];
  expect(addedAtTheTop(added, [...NEEDED, ...listed], atTheTop), 'Take these out: a text or evidence for the pull request belongs in the pull request, a document in docs/, scratch work in the temp folder').toEqual([]);
});

test('only what is new at the top itself is named', () => {
  expect(addedAtTheTop(['A-GOAL.pr.md', 'docs/A-GOAL.md', '메모.txt', 'bunfig.toml', ''], ['bunfig.toml'], ['docs', 'src'])).toEqual(['A-GOAL.pr.md', '메모.txt']);
  expect(addedAtTheTop(['메모.txt'.normalize('NFD')], ['메모.txt'])).toEqual([]);
});

test('a new folder at the top is named once, a new file in a folder that main has is not', () => {
  expect(addedAtTheTop(['.scene-baseline-RBQR2J/a.json', '.scene-baseline-RBQR2J/b/c.json', 'src/kit/new/index.ts', 'scratch/x'], [], ['src', 'docs']))
    .toEqual(['.scene-baseline-RBQR2J/', 'scratch/']);
  expect(addedAtTheTop(['tools/new.sh'], ['tools'], ['src'])).toEqual([]);
});
