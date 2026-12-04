import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitWorktree, stagedConflictMarkerFiles } from './seams.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@l', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@l' };
function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'seams-markers-')); dirs.push(d);
  execFileSync('git', ['init', '-q', '-b', 'main', d], { env });
  writeFileSync(join(d, 'a.ts'), 'export const a = 1;\n');
  execFileSync('git', ['-C', d, 'add', '-A'], { env }); execFileSync('git', ['-C', d, 'commit', '-q', '-m', 'base'], { env });
  return d;
}

test('a child commit with conflict markers in its added lines is refused and unstaged (#42378)', () => {
  const d = repo();
  writeFileSync(join(d, 'a.ts'), 'export const a = 1;\n<<<<<<< HEAD\nexport const b = 2;\n=======\nexport const c = 3;\n>>>>>>> origin/main\n');
  const r = commitWorktree(d, 'feat: bad merge');
  expect(r.ok).toBe(false);
  expect(r.out).toContain('conflict markers');
  expect(execFileSync('git', ['-C', d, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim()).toBe('1');
  expect(stagedConflictMarkerFiles(d)).toEqual([]);
});

test('a Markdown underline of seven = is not a marker; a clean commit goes through', () => {
  const d = repo();
  writeFileSync(join(d, 'doc.md'), 'Title\n=======\n\ntext\n');
  const r = commitWorktree(d, 'docs: title');
  expect(r.ok).toBe(true);
  expect(execFileSync('git', ['-C', d, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim()).toBe('2');
});
