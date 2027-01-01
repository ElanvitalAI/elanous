// Exercise the real self-review entry, ledger, guardian and mix with only the ACP brain faked.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-repo-fixture.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { setUserConfigOverlay } from '../../../user-config.js';
import { actsPath, readActs } from '../../../kit/elan-organ/act-doors.js';
import { emptyReviewLoopState, overloadedNow, pickReviewer, readReviewLoopState, writeReviewLoopState, type ReviewLoopPolicy } from '../../../kit/review-loop/index.js';
import { liveReviewMixPorts } from '../../../kit/elan-organ/guardian-levers.js';
import { fileReviewLedgerStore } from '../../../kit/stage-ledger/review.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveReviewFailureBlocks } from '../../../kit/review-mix/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ACP-BIN-MISSING-FALLBACK',
  title: 'Missing ACP binary is excluded with ledger evidence and returns after supply and cooldown',
  async run(ctx) {
    const root = join(ctx.universeRoot, `review-bin-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    const binary = join(root, 'claude-acp');
    const previous = setUserConfigOverlay(config => ({ ...config, acp: { ...config.acp, binaryPaths: { ...config.acp.binaryPaths, claude: binary } } }));
    try {
      if (!writeReviewLoopState(join(root, 'loop-agents', 'review-loop'), emptyReviewLoopState())) throw new Error('review-loop state write failed');
      const h = harness();
      h.deps.reviewPullRequest = reviewPullRequest;
      h.deps.makeAcpLlm = () => async () => { throw new Error('reviewer-bin-missing: ACP_BIN_BLOCKED(binary-missing)'); };
      const opts = { ...OPTS, acp: true, acpBackend: 'claude', json: true, placedBrain: { reviewer: 'claude-acp' as const, account: 'default' } };
      const results = [];
      for (const pr of ['5503', '5504', '5505']) {
        const r = await runSelfReviewCliCommand([pr], opts, h.deps);
        results.push({ reviewed: r.results[0]?.reviewed, code: r.results[0]?.reviewErrorCode });
      }
      const ledger = fileReviewLedgerStore(root).read();
      if (!ledger.ok) return simWorldFailure('review ledger unreadable', 'ledger-unreadable');
      const failures = ledger.rows.filter(r => r.phase === 'result' && r.meta?.reviewer === 'claude-acp' && r.meta?.failed === true && String(r.meta?.failureReason).startsWith('reviewer-bin-missing:'));
      const acts = readActs(actsPath(root, 'guardian')).filter(r => r.door === 'review-bin-supply');
      const policy = { ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 1 } };
      const decide = (pr: number, now = Date.now()) => decideReviewer({ pr, policy, signals: { codexLevel: null, claude: { account: 'default', home: null, looked: [], unmeasured: false }, grokUsable: false, weeklyUsableAt: () => false, geminiBlocked: null, failing: liveReviewFailureBlocks(root, policy, now) } });
      const blocked = decide(5506);
      const observed = { results, rows: failures.length, actCount: acts.length, actOk: acts[0]?.ok, actVersion: acts[0]?.version, overload: (readReviewLoopState(join(root, 'loop-agents', 'review-loop')).overload['claude-acp']?.streak ?? 0) > 0, primary: blocked.primary, selected: blocked.reviewer };
      const expected = { results: Array(3).fill({ reviewed: false, code: 'reviewer-bin-missing' }), rows: 3, actCount: 1, actOk: true, actVersion: 'review-mix:claude-acp', overload: true, primary: 'claude-acp', selected: 'gemini-acp' };
      ctx.recorder.event('review.bin-missing', { observed, expected, rows: failures, acts });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify({ observed, expected }), 'missing-binary-contract');
      writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      // Supplying the binary alone does not erase either live cooldown. Advance the fake
      // clock beyond the failure window and the review-loop cooldown, without writing a success.
      const now = Date.now();
      const future = now + 61 * 60_000;
      const state = readReviewLoopState(join(root, 'loop-agents', 'review-loop'));
      const loopPolicy: ReviewLoopPolicy = { overloadStreakMax: 2, overloadCoolMin: 30, swapNoStartMin: 10, noResultMin: 30, retryMax: 3, sameHeadRunMax: 3, retryExpireMin: 60, reviewWaitingMax: 10, trainRequestMaxAgeMin: 60 };
      const immediate = decide(5506, now);
      const recovered = decide(5506, future);
      const after = { missing: liveReviewMixPorts(root).binaryMissing('claude-acp').missing, immediate: pickReviewer(immediate, overloadedNow(state, loopPolicy, new Date(now), immediate)).reviewer, selected: pickReviewer(recovered, overloadedNow(state, loopPolicy, new Date(future), recovered)).reviewer, block: liveReviewFailureBlocks(root, policy, future)['claude-acp'] ?? null };
      const want = { missing: false, immediate: 'gemini-acp', selected: 'claude-acp', block: null };
      ctx.recorder.event('review.bin-supplied', { observed: after, expected: want });
      if (JSON.stringify(after) !== JSON.stringify(want)) return simWorldFailure(JSON.stringify({ observed: after, expected: want }), 'supply-recovery-contract');
      return { ok: true };
    } finally {
      setUserConfigOverlay(previous);
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    }
  },
}];
