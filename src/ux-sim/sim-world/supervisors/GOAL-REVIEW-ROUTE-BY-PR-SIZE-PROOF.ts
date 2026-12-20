// GOAL-REVIEW-ROUTE-BY-PR-SIZE-PROOF — REVIEW-ROUTE-BY-PR-SIZE (0.4.22).
// S: 12-20 01:xx #48332 (2.4 MB) · #48333 (260 KB) — the mix gave each PR to gemini-acp (review.yaml default cap) and every weighted lane
//    refused it input-too-large, while terra (its own larger cap) was usable but out of the mix at weight 0.
// Q: through the real self-review path, does a PR too large for every weighted lane go to a usable larger-cap reviewer the mix did not
//    weight (never to one blocked by a signal), and does a PR too large for every usable reviewer end in one split suggestion?
// REAL path: runSelfReviewCliCommand (the reviewer-mix lane loop · reviewInputCap · sizeFitLanes · splitSuggestion) · review.yaml caps.
// Real mix decision with synthetic weights and signals. The harness supplies PR data and the external reviewer.
// Literal expectations over the shipped caps · no LLM · no shadow mode.
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-ROUTE-BY-PR-SIZE-PROOF',
  title: '리뷰 믹스 레인이 모두 입력 한도보다 작으면 가중 0 이지만 쓸 수 있는 더 큰 한도 리뷰어로 · 신호로 막힌 리뷰어는 안 씀 · 전부 초과면 분할 제안',
  async run(ctx) {
    const priorFileLogging = debug.isFileEnabled();
    const priorConfig = getElanousConfigDirOverride();
    const priorState = process.env.ELANOUS_STATE_DIR;
    try {
      debug.setFileEnabled(false); // The shared logger resolves its directory before the sim sets its state root.
      const policy = loadReviewMixPolicy();
      const small = policy.inputCapBytes;                       // gemini-acp: the policy default
      const big = policy.reviewers.terra!.inputCapBytes ?? small; // terra: its row's own cap
      if (!(big > small)) return simWorldFailure(JSON.stringify({ small, big }), 'terra has a larger cap than the default');
      setElanousConfigDir(join(ctx.universeRoot, 'config'));
      process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
      const run = async (pr: string, size: number, mode?: 'quota' | 'refused' | 'blocked') => {
        const quota = mode === 'quota' || mode === 'refused';
        const diff = 'diff --git a/x b/x\n+' + 'x'.repeat(size) + '\n';
        const h = harness({ ghDiff: { status: 0, stdout: diff, stderr: '' } });
        const calls: number[] = [];
        const caps: number[] = [];
        h.deps.envModel = () => undefined;
        h.deps.decideReviewer = (n) => decideReviewer({
          pr: n,
          policy: { ...policy, whenBlocked: [], mix: { 'gemini-acp': 1, 'claude-acp': 0, terra: quota ? 1 : 0 } },
          signals: { codexLevel: null, geminiBlocked: null, grokUsable: false, weeklyUsableAt: () => false,
            claude: { account: null, home: null, looked: [], unmeasured: false },
            failing: mode === 'blocked' ? { terra: 'failure streak' } : {} },
          stickyReview: quota ? { reviewer: 'terra', subject: pr, failing: {} } : undefined,
        });
        h.deps.reviewPullRequest = async (input, llm) => {
          const cap = input.inputCapBytes ?? small;
          caps.push(cap);
          const result = await reviewPullRequest(input, async (prompt) => {
            calls.push(cap);
            await llm?.(prompt);
            if (quota) throw new Error('quota exhausted');
            return 'VERDICT: PASS\nMUST-FIX:\nSHOULD-FIX:';
          });
          // Also probe a transport that explicitly marks the same failure as terminal.
          return mode === 'refused' && result.failureReason === 'quota exhausted'
            ? { ...result, refusal: 'quota' } : result;
        };
        const out = await runSelfReviewCliCommand([pr], { ...OPTS, reviewerMix: undefined, json: true }, h.deps);
        return { caps, calls, splitLogged: h.emitted.some(e => e.event === 'review.split-suggested'), result: out.results[0] as Record<string, unknown> | undefined };
      };
      // ① #48333's shape: over the default cap, under terra's → gemini-acp refuses, terra (weight 0, usable) takes it; claude-acp never tried
      const fits = await run('48333', 260_000);
      if (fits.result?.reviewed !== true || fits.result.reviewer !== 'terra' || fits.caps.join() !== [small, big].join() || fits.calls.join() !== String(big))
        return simWorldFailure(JSON.stringify({ caps: fits.caps, reviewer: fits.result?.reviewer, reviewed: fits.result?.reviewed }), 'a PR over the weighted lanes goes to the usable larger-cap reviewer');
      // ② #48332's shape: over every usable cap → one split suggestion, no reviewer blocked by a signal is tried
      const over = await run('48332', 1_050_000);
      const reason = String(over.result?.failureReason ?? '');
      if (over.result?.reviewed !== false || over.result?.splitSuggested !== true || !reason.includes('split the PR') || !reason.includes(String(big))
        || over.calls.length || over.caps.join() !== [small, big].join())
        return simWorldFailure(JSON.stringify({ caps: over.caps, result: over.result }), 'a PR over every usable cap ends in a split suggestion');
      const blocked = await run('48334', 260_000, 'blocked');
      if (blocked.calls.length || blocked.caps.join() !== String(small) || blocked.result?.splitSuggested !== true)
        return simWorldFailure(JSON.stringify(blocked), 'a signal-blocked larger lane stays out');
      const mixed = await run('48335', 260_000, 'quota');
      if (mixed.caps[0] !== big || mixed.caps.at(-1) !== small || mixed.result?.reviewed !== false
        || !mixed.calls.length || mixed.calls.some(cap => cap !== big) || mixed.result.refusal
        || mixed.result.reviewerMixSelectedLane !== fits.result.reviewer || mixed.result.inputTooLarge || mixed.result.splitSuggested || mixed.splitLogged
        || !String(mixed.result.failureReason).includes('quota exhausted'))
        return simWorldFailure(JSON.stringify(mixed), 'preserve the fitting reviewer’s quota failure without suggesting a split');
      const refused = await run('48336', 260_000, 'refused');
      if (refused.caps.join() !== String(big) || refused.result?.refusal !== 'quota'
        || refused.result.splitSuggested || refused.splitLogged)
        return simWorldFailure(JSON.stringify(refused), 'an explicit refusal stops before any smaller lane');
      ctx.recorder.event('review-route-by-size', { small, big, fitsCaps: fits.caps, overCaps: over.caps });
      return { ok: true };
    } finally {
      if (priorConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(priorConfig);
      if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorState;
      debug.setFileEnabled(priorFileLogging);
    }
  },
}];
