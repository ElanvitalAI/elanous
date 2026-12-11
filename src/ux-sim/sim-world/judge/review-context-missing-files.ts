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
      const result = await runSelfReviewCliCommand(['5504'], { ...OPTS, full: true, json: true, model: 'sim-model-a', context: [path], contextText: ['x'.repeat(20000)] }, h.deps);
      const missing = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => 'VERDICT: FAIL\nMUST-FIX:\n- src/absent.ts was not provided');
      const normal = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => 'VERDICT: PASS');
      const row = result.results[0];
      ctx.recorder.event('review-context-missing', { result: result.results, diffDelivered: prompt.includes(diff), fileDelivered: prompt.includes(fileBody), missing, normal });
      if (!prompt.includes(diff) || !prompt.includes(fileBody) || row?.reviewed !== false || !JSON.stringify(row).includes(path)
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
