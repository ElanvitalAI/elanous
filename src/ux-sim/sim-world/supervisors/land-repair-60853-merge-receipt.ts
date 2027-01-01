import assert from 'node:assert/strict';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { pushHeadMoveReceipt, type HeadMoveReceipt } from '../../../land-graph/smart-merge/head-move-receipt.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-60853-MERGE-RECEIPT',
  title: 'The scene proves both sides survive the repaired merge receipt',
  async run(ctx) {
    const path = 'release/public-export.yaml';
    const w = new GitWorld({ [path]: 'include:\n  - src/**\nexclude:\n  - private/base/** # base\n' }, ctx.universeRoot);
    try {
      const head = w.onBranch('feature', { [path]: 'include:\n  - src/**\nexclude:\n  - private/base/** # author\n  - private/author/**\n' }, 'author', 'main');
      const main = w.onMain({ [path]: 'include:\n  - src/**\nexclude:\n  - private/base/** # main\n  - private/main/**\n' });
      w.a(['fetch', '-q', 'origin']); w.checkout('feature');
      assert.notEqual(w.authorRun(['merge', '--no-commit', '--no-ff', main]).status, 0, 'fixture must conflict');
      w.write({ [path]: 'include:\n  - src/**\nexclude:\n  - private/base/** # resolved\n  - private/author/**\n  - private/main/**\n' });
      const resolved = w.commit('resolve');
      const resultTree = w.a(['rev-parse', `${resolved}^{tree}`]);
      const mainPatch = w.a(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', main, resolved]) + '\n';
      w.l(['fetch', '-q', 'origin', 'main', 'feature']);
      const expected = { pr: 60853, branch: 'feature', head, main }; // source: #60853
      const receipt: HeadMoveReceipt = { schema: 'smart-merge-receipt/1', pr: 60853, branch: 'feature', headBefore: head, headAfter: head, main,
        status: 'merged', state: 'conflict', resolutions: [], verify: { markers: 'ok', revertGuard: 'ok', staleBase: 'ok', moved: 0, checks: 'green', detail: '' },
        at: '2026-12-31T00:00:00.000Z', mainPatch, resultTree };
      const after = pushHeadMoveReceipt(w.landRun, ctx.universeRoot, 'origin', expected, receipt);
      assert.equal(w.remoteHead('feature'), after);
      assert.equal(w.show(after, path), 'include:\n  - src/**\nexclude:\n  - private/base/** # resolved\n  - private/author/**\n  - private/main/**');
      assert.deepEqual(w.l(['rev-list', '--parents', '-n', '1', after]).split(' ').slice(1), [head, main]); // not-policy: one commit and its parents
      assert.throws(() => pushHeadMoveReceipt(w.landRun, ctx.universeRoot, 'origin', expected, receipt), /head moved/);
      assert.equal(w.remoteHead('feature'), after);
      ctx.recorder.event('merge-receipt', { pushed: true, parents: 2 }); // source: #60853
      return { ok: true };
    } catch (error) { return simWorldFailure('Merge receipt did not preserve both sides', String(error)); }
    finally { w.dispose(); }
  },
}];
