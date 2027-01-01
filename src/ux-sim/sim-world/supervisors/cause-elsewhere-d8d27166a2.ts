// Exercise the real review-mix CLI with synthetic PR data and external reviewer.
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-D8D27166A2',
  title: 'Oversized input does not select an unweighted larger reviewer',
  async run(ctx) {
    const logging = debug.isFileEnabled();
    const config = getElanousConfigDirOverride();
    const state = process.env.ELANOUS_STATE_DIR;
    try {
      debug.setFileEnabled(false);
      setElanousConfigDir(join(ctx.universeRoot, 'config'));
      process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
      const policy = loadReviewMixPolicy();
      const run = async (size: number) => {
        const h = harness({ ghDiff: { status: 0, stdout: 'diff --git a/x b/x\n+' + 'x'.repeat(size) + '\n', stderr: '' } });
        const caps: number[] = [];
        let calls = 0;
        h.deps.envModel = () => undefined;
        h.deps.decideReviewer = (pr) => decideReviewer({ pr,
          policy: { ...policy, whenBlocked: [], mix: { 'gemini-acp': 1, 'claude-acp': 0, terra: 0 } },
          signals: { codexLevel: null, geminiBlocked: null, grokUsable: false, weeklyUsableAt: () => false,
            claude: { account: null, home: null, looked: [], unmeasured: false }, failing: {} },
        });
        h.deps.reviewPullRequest = async (input, llm) => {
          caps.push(input.inputCapBytes ?? policy.inputCapBytes);
          return reviewPullRequest(input, async (prompt) => { calls++; await llm?.(prompt); return 'VERDICT: PASS\nMUST-FIX:\nSHOULD-FIX:'; });
        };
        const out = await runSelfReviewCliCommand(['48333'], { ...OPTS, reviewerMix: undefined, json: true }, h.deps);
        return { caps, calls, result: out.results[0] as Record<string, unknown> | undefined };
      };
      // source: #48333 — input between the default and terra caps.
      const oversized = await run(260_000);
      if (oversized.caps.join() !== '200000' || oversized.calls !== 0 || oversized.result?.reviewed !== false || oversized.result?.splitSuggested !== true)
        return simWorldFailure(JSON.stringify(oversized), 'oversized input must not select an unweighted larger reviewer');
      const normal = await run(0);
      if (normal.caps.join() !== '200000' || normal.calls !== 1 || normal.result?.reviewed !== true || normal.result?.reviewer !== 'gemini-acp')
        return simWorldFailure(JSON.stringify(normal), 'fitting input still uses the selected reviewer');
      ctx.recorder.event('review-size-route', { oversized, normal });
      return { ok: true };
    } finally {
      if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config);
      if (state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = state;
      debug.setFileEnabled(logging);
    }
  },
}];
