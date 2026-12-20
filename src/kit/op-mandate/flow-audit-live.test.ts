// OP-ELAN-IDLE-HAND-AUDIT (#48678 r1 C4): the install reader's git argv on a real repository with a real merge commit — a merge whose
// subject names no keyword is still classed by the paths it brought in (first parent diff), and the install itself is excluded.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFlowAudit, mergeClass } from './flow-audit.js';
import { mergeLogArgs, parseMergeLog } from './flow-audit-live.js';

test('merge commits carry their first-parent paths · classed by path alone · installed..main only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'op-flow-git-'));
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'README.md'), 'x\n'); git('add', '.'); git('commit', '-q', '-m', 'root');
    const installed = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'feature');
    mkdirSync(join(dir, 'src/kit/work-pull'), { recursive: true });
    writeFileSync(join(dir, 'src/kit/work-pull/claim.ts'), 'export {}\n'); git('add', '.'); git('commit', '-q', '-m', 'feature work');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', 'feature', '-m', 'Merge pull request #1 from x/feature');
    const merges = parseMergeLog(git(...mergeLogArgs(installed, '2000-01-01T00:00:00Z', 'main')));
    expect(merges.map(m => m.subject)).toEqual(['Merge pull request #1 from x/feature']);
    expect(merges[0]!.paths).toEqual(['src/kit/work-pull/claim.ts']);
    expect(mergeClass(merges[0]!, loadFlowAudit().install.classes)).toBe('dispatch');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
