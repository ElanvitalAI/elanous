// CAUSE-ELSEWHERE-6B9813D0BC — Oversized review input is reduced before reviewer fallback
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-6B9813D0BC',
  title: 'Oversized review input is reduced before reviewer fallback',
  async run(ctx) {
    const previousStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const h = harness({ reviews: [
        { verdict: 'fail', mustFix: [], shouldFix: [], reviewed: false, inputTooLarge: true,
          inputBytes: 250001, failureReason: 'input too large' },
        { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true },
      ] });
      h.deps.envModel = () => undefined;
      const result = await runSelfReviewCliCommand(['31002'], {
        intent: 'Preserve the whole change', json: true, reviewerMix: { sol: 1, claude: 1, glm: 0 },
      }, h.deps);
      const row = result.results[0];
      const reduced = h.reviewInputs[1];
      ctx.recorder.event('review.input-reduction-route', {
        calls: h.reviewInputs.length,
        selectedLane: row?.reviewerMixSelectedLane,
        reducedCap: reduced?.inputCapBytes,
        apiModels: h.apiModels,
      });
      if (result.failed !== 0 || row?.reviewed !== true)
        return simWorldFailure('input-too-large did not recover through the reduction route');
      if (h.reviewInputs.length !== 2 || h.apiModels.length !== 2 || h.apiModels[0] !== 'gpt-6-sol' || h.apiModels[1] !== 'gpt-6-sol')
        return simWorldFailure('input-too-large continued to a different attempt instead of retrying the same reviewer');
      if (row.reviewerMixPrimaryLane !== 'sol' || row.reviewerMixSelectedLane !== 'sol' || h.acpLlmOpts.length !== 0)
        return simWorldFailure('input reduction did not keep the original lane');
      if (reduced?.inputCapBytes !== 200000)
        return simWorldFailure('reduction retry did not carry the literal Sol input cap');
      return { ok: true as const };
    } finally {
      if (previousStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousStateDir;
    }
  },
}];
