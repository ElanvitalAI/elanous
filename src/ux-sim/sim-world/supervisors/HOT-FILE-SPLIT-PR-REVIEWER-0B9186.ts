import * as reviewer from '../../../agent-substrate/pr-reviewer.js';
import { buildReviewPrompt } from '../../../agent-substrate/pr-review-prompt.js';
import { parseReviewResult } from '../../../agent-substrate/pr-review-result.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'HOT-FILE-SPLIT-PR-REVIEWER-0B9186';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'PR review preserves blockers and refuses missing verdicts after the split',
  async run({ recorder }) {
    const input = { phaseIntent: 'Preserve validation', prDiff: '-validate(input);\n+save(input);' };
    let delivered = false;
    const blocked = await reviewer.reviewPullRequest(input, async prompt => {
      delivered = prompt.includes(input.prDiff) && prompt.includes(input.phaseIntent);
      return 'VERDICT: FAIL\nMUST-FIX:\n- Validation removed';
    });
    const missing = await reviewer.reviewPullRequest(input, async () => 'Reviewer unavailable');
    const wired = reviewer.buildReviewPrompt === buildReviewPrompt && reviewer.parseReviewResult === parseReviewResult;
    const pass = wired && delivered && blocked.reviewed === true && blocked.verdict === 'fail'
      && blocked.mustFix.includes('Validation removed') && missing.reviewed === false
      && missing.failureReason === 'no-verdict-line';
    const observed = { wired, delivered, blocked, missing };
    recorder.event('done-when', { cell, pass, ...observed });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
