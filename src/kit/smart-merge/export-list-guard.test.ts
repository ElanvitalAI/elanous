import { expect, test } from 'bun:test';
import { exportListPolicies, guardExportList } from './export-list-guard.js';
import { mergeRegistry } from './registry-merge.js';
import { GitWorld } from './fixture.js';
import { mergeWorktreeThroughKit } from './worktree-merge.js';

const path = 'release/public-export.yaml';
const policy = exportListPolicies().find(p => p.path === path)!;
const base = 'include:\n  - src/**\n  - test/**\nexclude:\n  - private/base/**\n';
const pr = base.replace('  - test/**\n', '').replace('exclude:\n', 'exclude:\n  - private/shared/** # pr\n  - private/pr/**\n');
const main = base.replace('exclude:\n', 'exclude:\n  - private/shared/** # main\n  - private/main/**\n');

test('union is checked by values; removals of includes cannot be undone', () => {
  const good = 'include:\n  - src/**\n  - extra/**\nexclude:\n  - private/base/**\n  - private/shared/**\n  - private/pr/**\n  - private/main/**\n';
  expect(guardExportList(base, pr, main, good, policy).ok).toBe(true);
  expect(guardExportList(base, pr, main, good.replace('  - private/main/**\n', ''), policy)).toMatchObject({ ok: false, missing: ['private/main/**'] });
  expect(guardExportList(base, pr, main, good.replace('include:\n', 'include:\n  - test/**\n'), policy).ok).toBe(false);
  expect(guardExportList(base, pr, main, 'exclude: [broken', policy).ok).toBe(false);
});

test('the rule rejects either side removing a block even if the result restores it', () => {
  const removed = base.replace('  - private/base/**\n', '');
  expect(guardExportList(base, removed, main, main, policy).removedBlock).toBe(true);
  expect(mergeRegistry(path, base, removed, main).ok).toBe(false);
  expect(mergeRegistry(path, base, removed, base).ok).toBe(false);
});

test('overlapping insertions keep main spelling and PR-only items once', () => {
  const ours = base.replace('exclude:\n', 'exclude:\n  - private/shared/** # ours\n  - private/only-ours/**\n');
  const theirs = base.replace('exclude:\n', 'exclude:\n  - private/shared/** # main\n  - private/only-main/**\n');
  const merged = mergeRegistry(path, base, ours, theirs);
  expect(merged.ok).toBe(true);
  if (!merged.ok) return;
  expect(merged.text).toContain('  - private/shared/** # main');
  expect(merged.text).not.toContain('  - private/shared/** # ours');
  expect(merged.text).toContain('  - private/only-ours/**');
  expect(guardExportList(base, ours, theirs, merged.text, policy).ok).toBe(true);
});

test('a main-side removal stays removed while PR-only additions remain', () => {
  const b = 'include:\n  - src/**\nexclude:\n  - private/retired/**\n  - private/kept/**\n';
  const ours = b.replace('  - private/retired/**\n', '  - private/new/**\n  - private/retired/**\n');
  const theirs = b.replace('  - private/retired/**\n', '');
  const clean = theirs.replace('exclude:\n', 'exclude:\n  - private/new/**\n');
  expect(guardExportList(b, ours, theirs, clean, policy)).toMatchObject({ ok: true, removedBlock: false });
  expect(guardExportList(b, ours, theirs, clean + '  - private/retired/**\n', policy).ok).toBe(true);
  expect(guardExportList(b, theirs, b, theirs, policy)).toMatchObject({ ok: false, missing: ['private/retired/**'], removedBlock: true });
  const merged = mergeRegistry(path, b, ours, theirs);
  expect(merged.ok).toBe(true);
  if (merged.ok) {
    expect(merged.text).not.toContain('private/retired/**');
    expect(merged.text).toContain('private/new/**');
  }
});

test('clean worktree merge follows an earlier main-side exclusion removal', async () => {
  const b = 'include:\n  - src/**\nexclude:\n  - private/retired/**\n  - private/kept/**\n';
  const w = new GitWorld({ [path]: b, 'feature.txt': 'before\n' });
  try {
    w.onBranch('clean-old-pr', { 'feature.txt': 'after\n' }, 'pr', 'main');
    w.onMain({ [path]: b.replace('  - private/retired/**\n', '') });
    w.a(['fetch', '-q', 'origin']); w.checkout('clean-old-pr');
    const result = await mergeWorktreeThroughKit(w.author, 'origin/main');
    expect(result.status).toBe('merged');
    expect(result.guardTripped).toBeUndefined();
    expect(w.a(['show', `HEAD:${path}`])).not.toContain('private/retired/**');
  } finally { w.dispose(); }
});

test('a worktree brain resolution cannot commit a missing main exclusion', async () => {
  const b = 'include:\n  - src/**\nexclude:\n  - private/base/** # base\n';
  const ours = b.replace('# base', '# pr') + '  - private/pr/**\n';
  const theirs = b.replace('# base', '# main') + '  - private/main/**\n';
  const w = new GitWorld({ [path]: b });
  try {
    const head = w.onBranch('export-worktree', { [path]: ours }, 'pr', 'main');
    w.onMain({ [path]: theirs });
    w.a(['fetch', '-q', 'origin']); w.checkout('export-worktree');
    const result = await mergeWorktreeThroughKit(w.author, 'origin/main', { llm: async () => ours });
    expect(result.guardTripped).toBe(true);
    expect(result.reason).toContain('The lines that block publication would shrink. DIRECTOR reads it.');
    expect(w.a(['rev-parse', 'HEAD'])).toBe(head);
    expect(w.remoteHead('export-worktree')).toBe(head);
  } finally { w.dispose(); }
});
