import { expect, test } from 'bun:test';
import { GitWorld } from '../../kit/smart-merge/fixture.js';
import { pushHeadMoveReceipt, type HeadMoveReceipt } from './head-move-receipt.js';

test('a pinned clash result keeps main, and wrong head, tree or author advance never pushes', () => {
  const w = new GitWorld({ 'story.txt': 'base\n' });
  try {
    const base = w.a(['rev-parse', 'HEAD']);
    const head = w.onBranch('feature', { 'story.txt': 'author\n' }, 'author', base);
    const main = w.onMain({ 'story.txt': 'main fix\n' });
    w.a(['fetch', '-q', 'origin']); w.checkout('feature');
    expect(w.authorRun(['merge', '--no-commit', '--no-ff', main]).status).not.toBe(0); // not-policy: git failure demonstrates a real clash
    w.write({ 'story.txt': 'author\nmain fix\n' });
    const resolved = w.commit('resolve');
    const resultTree = w.a(['rev-parse', `${resolved}^{tree}`]);
    const mainPatch = w.a(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', main, resolved]) + '\n';
    w.l(['fetch', '-q', 'origin', 'main', 'feature']);
    const expected = { pr: 1, branch: 'feature', head, main }; // not-policy: fixture PR number
    const receipt: HeadMoveReceipt = { schema: 'smart-merge-receipt/1', pr: expected.pr, branch: expected.branch, headBefore: head, headAfter: head, main,
      status: 'merged', state: 'conflict', resolutions: [], verify: { markers: 'ok', revertGuard: 'ok', staleBase: 'ok', moved: 0, checks: 'green', detail: '' }, at: new Date().toISOString(), mainPatch, resultTree }; // not-policy: no moved lines in fixture
    const push = (r = receipt) => pushHeadMoveReceipt(w.landRun, w.root, 'origin', expected, r);
    expect(() => push({ ...receipt, headBefore: main })).toThrow('receipt');
    expect(() => push({ ...receipt, resultTree: head })).toThrow('tree mismatch');
    expect(w.remoteHead('feature')).toBe(head);
    w.onMain({ 'other.txt': 'landed meanwhile\n' }); // the next landing does not void the answer
    expect(() => push({ ...receipt, verify: { ...receipt.verify, checks: 'skipped' } })).toThrow('receipt');
    const after = push();
    expect(w.remoteHead('feature')).toBe(after);
    expect(w.show(after, 'story.txt')).toBe('author\nmain fix');
    expect(w.l(['rev-list', '--parents', '-n', '1', after]).split(' ').slice(1)).toEqual([head, main]); // not-policy: one commit and its parents
    expect(() => push()).toThrow('head moved');
    expect(w.remoteHead('feature')).toBe(after);
  } finally { w.dispose(); }
});

test('a check-server receipt cannot push a tree that drops a main export exclusion', () => {
  const path = 'release/public-export.yaml';
  const base = 'include:\n  - src/**\nexclude:\n  - private/base/** # base\n';
  const pr = base.replace('# base', '# pr') + '  - private/pr/**\n';
  const mainText = base.replace('# base', '# main') + '  - private/main/**\n';
  const w = new GitWorld({ [path]: base });
  try {
    const head = w.onBranch('export-pr', { [path]: pr }, 'author', 'main');
    const main = w.onMain({ [path]: mainText });
    w.a(['fetch', '-q', 'origin']); w.checkout('export-pr');
    expect(w.authorRun(['merge', '--no-commit', '--no-ff', main]).status).not.toBe(0);
    w.write({ [path]: pr });
    const bad = w.commit('lossy brain result');
    const resultTree = w.a(['rev-parse', `${bad}^{tree}`]);
    const mainPatch = w.a(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', main, bad]) + '\n';
    w.l(['fetch', '-q', 'origin', 'main', 'export-pr']);
    const expected = { pr: 2, branch: 'export-pr', head, main };
    const receipt: HeadMoveReceipt = { schema: 'smart-merge-receipt/1', pr: 2, branch: expected.branch, headBefore: head, headAfter: head, main,
      status: 'merged', state: 'conflict', resolutions: [], verify: { markers: 'ok', revertGuard: 'ok', staleBase: 'ok', moved: 0, checks: 'green', detail: '' }, at: new Date().toISOString(), mainPatch, resultTree };
    expect(() => pushHeadMoveReceipt(w.landRun, w.root, 'origin', expected, receipt)).toThrow('The lines that block publication would shrink. DIRECTOR reads it.');
    expect(w.remoteHead('export-pr')).toBe(head);
    w.write({ [path]: 'include:\n  - src/**\nexclude:\n  - private/base/** # resolved\n  - private/pr/**\n  - private/main/**\n' });
    const good = w.commit('preserve both sides');
    const goodReceipt = { ...receipt, resultTree: w.a(['rev-parse', `${good}^{tree}`]),
      mainPatch: w.a(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', main, good]) + '\n' };
    const after = pushHeadMoveReceipt(w.landRun, w.root, 'origin', expected, goodReceipt);
    expect(w.remoteHead('export-pr')).toBe(after);
    expect(w.show(after, path)).toBe('include:\n  - src/**\nexclude:\n  - private/base/** # resolved\n  - private/pr/**\n  - private/main/**');
    expect(w.l(['rev-list', '--parents', '-n', '1', after]).split(' ').slice(1)).toEqual([head, main]); // not-policy: one commit and its parents
  } finally { w.dispose(); }
});
