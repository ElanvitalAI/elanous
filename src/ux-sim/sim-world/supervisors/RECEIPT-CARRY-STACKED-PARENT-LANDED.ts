import assert from 'node:assert/strict';
import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import { ownIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import type { SimWorldScenario } from '../types.js';

const file = 'src/shared.ts';
const base = Array.from({ length: 8 }, (_, i) => `line${i + 1}`).join('\n') + '\n';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RECEIPT-CARRY-STACKED-PARENT-LANDED',
  title: 'Carry stacked receipts only for the unchanged child',
  async run(ctx) {
    const outcomes: string[] = [];
    try {
      for (const mode of ['parent-only', 'other-main', 'conflict'] as const) {
        const w = new GitWorld({ 'src/parent.ts': 'export const p = 0;\n', [file]: base });
        try {
          w.onBranch('parent', { 'src/parent.ts': 'export const p = 1;\n' }, 'parent work', 'main');
          const line = mode === 'conflict' ? 'line2' : 'line8';
          const oldHead = w.onBranch('child', { [file]: base.replace(line, `${line}-child`) }, 'child work', 'origin/parent');
          w.l(['fetch', 'origin']);
          const identity = ownIdentity(w.landRun, oldHead, loadReceiptIdentityPolicy());
          assert.ok(identity.ok, 'measured receipt identity');
          w.squashLand('parent', 'land parent (#101)');
          if (mode !== 'parent-only') w.onMain({ [file]: base.replace(mode === 'conflict' ? 'line2' : 'line1', mode === 'conflict' ? 'line2-other' : 'line1-other') }, 'other PR (#102)');
          let newHead: string;
          if (mode === 'conflict') {
            w.a(['fetch', '-q', 'origin']);
            w.checkout('child');
            w.a(['reset', '-q', '--hard', 'origin/child']);
            assert.notEqual(w.authorRun(['merge', '-q', '--no-edit', 'origin/main']).status, 0);
            w.write({ [file]: base.replace('line2', 'line2-resolved') });
            newHead = w.commit('resolve conflict');
            w.a(['push', '-q', 'origin', 'child']);
          } else newHead = w.mergeMainInto('child');
          w.l(['fetch', 'origin']);
          const decide = (kind: 'review-clear' | 'pregate-green') => carryReceipt({ repo: w.land, stateRoot: w.root, pr: 103, kind, oldHead, newHead, recordedPatchId: identity.patchId });
          const review = decide('review-clear');
          const check = decide('pregate-green');
          if (mode === 'parent-only') {
            assert.equal(review.verdict, 'carry');
            assert.equal(check.verdict, 'carry');
            assert.deepEqual(review.evidence.overlap, []);
            assert.deepEqual(check.evidence.overlap, []);
          } else if (mode === 'other-main') {
            assert.equal(review.verdict, 'carry');
            assert.equal(check.verdict, 'rerun');
            assert.deepEqual(review.evidence.overlap, [file]);
            assert.deepEqual(check.evidence.overlap, [file]);
          } else {
            assert.equal(review.verdict, 'rerun');
            assert.equal(check.verdict, 'rerun');
          }
          outcomes.push(`${mode}:${review.verdict}/${check.verdict}`);
        } finally { w.dispose(); }
      }
      ctx.recorder.event('stacked-parent-carry', { outcomes });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'stacked receipt carry contract failed', diff: String(error) };
    }
  },
}];
