import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { reviewPullRequest, renderReview } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/example.ts';
const diff = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+export const example = true;\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CONTEXT-MISSING-FILES',
  title: 'Refuse a missing-file verdict contradicted by the review payload',
  async run(ctx) {
    const priorConfig = getElanousConfigDirOverride();
    const priorState = process.env.ELANOUS_STATE_DIR;
    setElanousConfigDir(join(ctx.universeRoot, 'config'));
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const h = harness({ ghDiff: { status: 0, stdout: diff, stderr: '' } });
      let prompt = '';
      const fileBody = 'source body\n'.repeat(3000);
      h.deps.readReferencedFile = requested => requested === path ? { kind: 'ok', contents: fileBody } : { kind: 'missing' };
      h.deps.reviewPullRequest = reviewPullRequest;
      h.deps.renderReview = renderReview;
      h.deps.makeApiLlm = () => async input => { prompt = input; return `VERDICT: FAIL\nMUST-FIX:\n- ${path} was not provided`; };
      const replay = () => runSelfReviewCliCommand(['45073'], { ...OPTS, full: true, json: true, model: 'sim-model-a', context: [path], contextText: ['x'.repeat(20000)] }, h.deps);
      const result = await replay();
      const repeated = await replay();
      const prior = await reviewPullRequest({ prDiff: diff, phaseIntent: 'Re-check the prior blocker on the new head', deltaReview: true, reviewContext: { round: 4 }, reviewerContext: [{ label: path, body: fileBody }, { label: 'notes', body: 'x'.repeat(20000) }] }, async () => 'VERDICT: FAIL\nMUST-FIX:\n- example.ts implementation was not provided; prior blocker remains open');
      const missing = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => 'VERDICT: FAIL\nMUST-FIX:\n- src/absent.ts was not provided');
      const normal = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => 'VERDICT: PASS');
      const row = result.results[0];
      const repeatRow = repeated.results[0];
      const diffBudget = row?.diffBudget;
      const contextBudget = row?.contextBudget;
      ctx.recorder.event('review-context-missing', { result: result.results, diffDelivered: prompt.includes(diff), fileDelivered: prompt.includes(fileBody), missing, normal });
      if (!prompt.includes(diff) || !prompt.includes(fileBody) || row?.reviewed !== false || !JSON.stringify(row).includes(path)
        || typeof diffBudget !== 'object' || diffBudget === null
        || !('omittedFiles' in diffBudget) || diffBudget.omittedFiles !== 0
        || !('truncated' in diffBudget) || diffBudget.truncated !== false
        || typeof contextBudget !== 'object' || contextBudget === null
        || !('truncated' in contextBudget) || contextBudget.truncated !== true
        || !Array.isArray(row.mustFix) || row.mustFix.length !== 0
        || repeatRow?.reviewed !== false || !Array.isArray(repeatRow.mustFix) || repeatRow.mustFix.length !== 0
        || !JSON.stringify(repeatRow).includes('src/example.ts')
        || prior.reviewed !== false || prior.mustFix.length !== 0 || !prior.failureReason?.includes('src/example.ts')
        || missing.reviewed !== true || missing.verdict !== 'fail' || missing.mustFix[0] !== 'src/absent.ts was not provided'
        || normal.reviewed !== true || normal.verdict !== 'pass') {
        return { ok: false, diff: `expected refusal for ${path}, full inputs and preserved edge verdicts; observed ${JSON.stringify(row)}` };
      }
      return { ok: true };
    } finally {
      if (priorConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(priorConfig);
      if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorState;
    }
  },
}];
