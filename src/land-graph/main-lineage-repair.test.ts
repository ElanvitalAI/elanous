import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repairMainLineage } from './main-lineage-repair.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function repository(name: string): string {
  const root = mkdtempSync(join(tmpdir(), name)); roots.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Synthetic'); git(root, 'config', 'user.email', 'synthetic@example.invalid');
  commit(root, 'root');
  return root;
}
function commit(root: string, name: string): string {
  writeFileSync(join(root, name), name); git(root, 'add', '.'); git(root, 'commit', '-qm', name);
  return git(root, 'rev-parse', 'HEAD');
}
/** A topic that shares nothing with main; origin is a real remote, as in every checkout of ours. */
function unrelated(name: string): { root: string; canonical: string; previous: string } {
  const source = repository(`${name}-main-`), canonical = git(source, 'rev-parse', 'HEAD');
  const root = repository(`${name}-`); git(root, 'checkout', '-q', '-b', 'topic');
  git(root, 'mv', 'root', 'topic'); writeFileSync(join(root, 'topic'), 'topic'); git(root, 'add', '.');
  git(root, 'commit', '-q', '--amend', '-m', 'topic');
  git(root, 'remote', 'add', 'origin', `file://${source}`); git(root, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
  return { root, canonical, previous: git(root, 'rev-parse', 'HEAD') };
}

// The live caller points at HQ's own repository. Before #67236 both of these were left alone.
test('a checkout that shares history with main is left as it is', () => {
  const root = repository('lineage-related-');
  const behind = git(root, 'rev-parse', 'HEAD');
  git(root, 'branch', 'topic');
  const canonical = commit(root, 'main');
  git(root, 'update-ref', 'refs/remotes/origin/main', canonical);
  git(root, 'checkout', '-q', 'topic');
  expect(repairMainLineage(root, { canonicalMain: canonical, previousLineage: behind, unrelatedHistories: true })).toEqual({ ok: true, detail: `merge-base ${behind}` });
  expect(git(root, 'rev-parse', 'HEAD')).toBe(behind);
  const own = commit(root, 'topic');
  expect(repairMainLineage(root, { canonicalMain: canonical, previousLineage: own, unrelatedHistories: true }).ok).toBe(true);
  expect(git(root, 'rev-parse', 'HEAD')).toBe(own);
});

test('a checkout that shares nothing with main is put onto it', () => {
  const { root, canonical, previous } = unrelated('lineage-unrelated');
  expect(repairMainLineage(root, { canonicalMain: canonical, previousLineage: previous, unrelatedHistories: true }).ok).toBe(true);
  expect(git(root, 'merge-base', 'origin/main', 'HEAD')).toBe(canonical);
  expect(git(root, 'show', 'HEAD:topic')).toBe('topic');
});

test('a folder with changes and a repository without a folder are never rewritten', () => {
  const { root, canonical, previous } = unrelated('lineage-changed');
  const facts = { canonicalMain: canonical, previousLineage: previous, unrelatedHistories: true } as const;
  writeFileSync(join(root, 'not-committed'), 'work');
  expect(repairMainLineage(root, facts)).toMatchObject({ ok: false, detail: expect.stringContaining('changes that are not committed') });
  expect(git(root, 'rev-parse', 'HEAD')).toBe(previous);
  rmSync(join(root, 'not-committed'));
  // HQ's own repository: no working folder beside it, and core.bare is false.
  expect(repairMainLineage(join(root, '.git'), facts)).toMatchObject({ ok: false, detail: expect.stringContaining('without a working folder') });
  git(root, 'config', 'core.bare', 'true');
  expect(repairMainLineage(join(root, '.git'), facts).ok).toBe(false);
  expect(git(join(root, '.git'), 'rev-parse', 'HEAD')).toBe(previous);
});
