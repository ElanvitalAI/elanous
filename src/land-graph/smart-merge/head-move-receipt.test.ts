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
    const headPatch = w.a(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', head, resolved]) + '\n';
    w.l(['fetch', '-q', 'origin', 'main', 'feature']);
    const expected = { pr: 1, branch: 'feature', head, main }; // not-policy: fixture PR number
    const receipt: HeadMoveReceipt = { schema: 'smart-merge-receipt/1', pr: expected.pr, branch: expected.branch, headBefore: head, headAfter: head, main,
      status: 'merged', state: 'conflict', resolutions: [], verify: { markers: 'ok', revertGuard: 'ok', staleBase: 'ok', moved: 0, checks: 'green', detail: '' }, at: new Date().toISOString(), headPatch, resultTree }; // not-policy: no moved lines in fixture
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
