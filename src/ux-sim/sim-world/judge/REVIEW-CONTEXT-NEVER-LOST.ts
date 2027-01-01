import { deepStrictEqual, ok } from 'node:assert/strict';
import { join } from 'node:path';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-repo-fixture.js';
import { reviewerContextArgs, runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CONTEXT-NEVER-LOST',
  title: 'Review refuses outside context and retains PR files with caller notes',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, 'review-state'));
      const refused = harness();
      refused.deps.readReferencedFile = () => ({ kind: 'outside-repository' });
      const outside = await runSelfReviewCliCommand(['5502'], {
        ...OPTS, json: true, contextOrder: reviewerContextArgs(['--context', '../outside.md']),
      }, refused.deps);
      ctx.recorder.event('outside-context', { failed: outside.failed, reviews: refused.reviewInputs.length });
      deepStrictEqual(outside.failed, 1);
      deepStrictEqual(outside.results.map(row => ({ pr: row.pr, reviewed: row.reviewed, refusal: row.refusal })),
        [{ pr: '5502', reviewed: false, refusal: 'context-outside-repository' }]);
      deepStrictEqual(refused.reviewInputs.length, 0);
      ok(refused.errs.join('\n').includes('../outside.md'));

      for (const mode of ['file', 'text'] as const) {
        const h = harness();
        h.deps.readReferencedFile = () => ({ kind: 'ok', contents: 'Local note' });
        const args = mode === 'file' ? ['--context', 'note.md'] : ['--context-text', 'Text note'];
        const result = await runSelfReviewCliCommand(['5502'], {
          ...OPTS, json: true, noContextPack: true, contextOrder: reviewerContextArgs(args),
        }, h.deps);
        ctx.recorder.event('review-context', { mode, reviews: h.reviewInputs.length, failed: result.failed });
        deepStrictEqual(result.failed, 0);
        deepStrictEqual(h.reviewInputs.length, 1);
        deepStrictEqual(h.reviewInputs[0]?.reviewerContext, [
          { label: 'x', body: '{}' },
          mode === 'file' ? { label: 'note.md', body: 'Local note' } : { label: 'provided text', body: 'Text note' },
        ]);
      }
      return { ok: true };
    } finally {
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    }
  },
}];
