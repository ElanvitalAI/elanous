// CONFLICT-REPAIR-SMALL-CHECKOUT: the folder of a merge holds the files in conflict, and the whole tree once somebody asks for it.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { GitWorld } from './fixture.js';
import { beforePush, loadRepairPolicy } from './repair-lane.js';
import { openMergeFolder } from './small-checkout.js';
import { smartRefreshSync } from './smart-refresh.js';

const here = (wt: string) => spawnSync('find', ['.', '-type', 'f', '-not', '-name', '.git'], { cwd: wt, encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).map(p => p.slice(2)).sort();
const FILES = { 'a.ts': 'export const a = 1;\n', 'deep/b.ts': 'export const b = 1;\n', 'deep/b.test.ts': 'test\n', 'c.md': 'c\n' };
function folder(run: (o: { w: GitWorld; wt: string; head: string; main: string }) => void, small = true) {
  const w = new GitWorld(FILES), dir = mkdtempSync(join(tmpdir(), 'small-checkout-'));
  try {
    const head = w.onBranch('pr', { 'deep/b.ts': 'export const b = 2;\n' }, 'pr', 'main');
    const main = w.onMain({ 'deep/b.ts': 'export const b = 3;\n', 'c.md': 'c2\n' });
    w.l(['fetch', '-q', 'origin', 'main', 'pr']);
    if (!small) w.l(['config', '--unset', 'extensions.worktreeConfig']);
    run({ w, wt: join(dir, 'wt'), head, main });
  } finally { rmSync(dir, { recursive: true, force: true }); w.dispose(); }
}

test('only the file in conflict is written, it can be staged, and the merge is the merge of a whole checkout', () => {
  folder(({ w, wt, head, main }) => {
    const f = openMergeFolder(w.landRun, cwd => gitAt(cwd), wt, head)!;
    expect(here(wt)).toEqual([]);
    expect(f.git(['merge', '--no-edit', main]).status).toBe(1);
    expect(here(wt)).toEqual(['deep/b.ts']);
    writeFileSync(join(wt, 'deep/b.ts'), 'export const b = 4;\n');
    expect(f.git(['add', '--', 'deep/b.ts']).status).toBe(0);
    // asked for in the middle of the work: the rest comes, what was resolved stays
    expect(f.fill()).toBe(true);
    expect([here(wt), readFileSync(join(wt, 'deep/b.ts'), 'utf8'), readFileSync(join(wt, 'c.md'), 'utf8')]).toEqual([Object.keys(FILES).sort(), 'export const b = 4;\n', 'c2\n']);
    expect(f.git(['commit', '-q', '-m', 'merged']).status).toBe(0);
    expect(f.git(['status', '--porcelain']).stdout).toBe('');
    expect(f.git(['diff', '--name-only', main, 'HEAD']).stdout.trim()).toBe('deep/b.ts');
    // the shared settings of the repository are as they were
    expect(w.landRun(['config', '--get', 'core.sparseCheckout']).stdout).toBe('');
  });
});

test('the whole tree can be asked for while files are still in conflict', () => {
  folder(({ w, wt, head, main }) => {
    const f = openMergeFolder(w.landRun, cwd => gitAt(cwd), wt, head)!;
    f.git(['merge', '--no-edit', main]);
    expect(f.fill()).toBe(true);
    expect(here(wt)).toEqual(Object.keys(FILES).sort());
    expect(f.git(['diff', '--name-only', '--diff-filter=U']).stdout.trim()).toBe('deep/b.ts');
    expect(readFileSync(join(wt, 'deep/b.ts'), 'utf8')).toContain('<<<<<<<');
  });
});

test('a repository without settings of its own for each worktree gets the whole checkout and keeps its settings', () => {
  folder(({ w, wt, head }) => {
    expect(openMergeFolder(w.landRun, cwd => gitAt(cwd), wt, head)!.fill()).toBe(true);
    expect(here(wt)).toEqual(Object.keys(FILES).sort());
    expect(w.l(['config', '--list', '--local'])).not.toMatch(/sparse/iu);
  }, false);
});

test('the tests of a repaired branch are found without the tree and run with it', () => {
  const w = new GitWorld(FILES);
  try {
    const head = w.onBranch('pr', { 'deep/b.ts': 'export const b = 2;\n' }, 'pr', 'main');
    w.onMain({ 'deep/b.ts': 'export const b = 1;\nexport const more = 1;\n', 'c.md': 'c2\n' });
    const seen: unknown[] = [], out: Parameters<typeof beforePush>[2] = {};
    const push = beforePush({ ...loadRepairPolicy()!, generators: [], fix: [] }, { exec: () => ({ ok: true, out: '' }), focused: (wt, files) => { seen.push(files, here(wt)); return { ok: true, why: '' }; } }, out);
    const r = smartRefreshSync({ repo: w.land, pr: 1, head, branch: 'pr', lockDir: w.lockDir, extraResolve: (git, wt, left) => {
      for (const f of left) { writeFileSync(join(wt, f.path), 'export const b = 2;\nexport const more = 1;\n'); git(['add', '--', f.path]); }
      return { resolved: left.map(f => ({ path: f.path, rule: 'repair-take-main' as const })), remaining: [] };
    }, beforePush: push });
    expect(r).toMatchObject({ result: 'merged', pushed: true });
    expect(seen).toEqual([['deep/b.test.ts'], Object.keys(FILES).sort()]);
  } finally { w.dispose(); }
});
