import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { liveReviewSwapPorts, reviewerSwapLever } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { emptyReviewLoopState, overloadedNow, readReviewLoopState, reviewLoopPolicy, runState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewQueuedRefire } from '../../../kit/stage-capacity/levers.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T07:50:31.299Z'), MIN = 60_000, HEAD = 'a'.repeat(40);
type Run = { reviewer: string; min: number; end: 'done' | 'refused' | 'failed' | 'overload' };

/** 출처: 12-22 16:50 KST — five runs were refused because their PR's head had moved. The lever read their run counts as terra ×9 · gemini ×3
 *  failures and took both out while they answered every other review. No review started until the cool-down ended; seven waiver cards went out. */
/** The outside readings only: two reviewers with work, both signed in. The live decision and the live levers do the rest. */
export const reviewFacts = (now: number, claudeAccount: string | null = 'sim') => ({
  now, allocation: { mix: { ...loadReviewMixPolicy().mix, terra: 1, 'claude-acp': 1, 'gemini-acp': 0, 'agy-claude': 0, grok: 0 }, claudeAccount, claudeHome: null },
  grokQuota: { timestamp: () => now, cached: () => 'unknown' as const, accountCapPercent: () => 100,
    rows: () => ['claude', 'codex'].map(provider => ({ provider, account: 'sim', status: 'ok', usedPercent: 10 })) },
  codexLevel: () => 'L0' as const, geminiBlocked: () => null, grokUsable: () => false, failing: () => ({}),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEWER-SWAP-BLAMES-ITS-OWN-FAILURES', title: 'A lever takes a reviewer out only for its own overload answers, never the last working one, and a swap that stops every start ends itself',
  async run(ctx) {
    const [a, b] = ['terra', 'claude-acp'] as const, facts = (claudeAccount: string | null = 'sim') => reviewFacts(NOW, claudeAccount);
    const world = (name: string, runs: readonly Run[], outside = facts()) => {
      const root = join(ctx.universeRoot, name), home = join(root, 'loop-agents', 'review-loop'); rmSync(root, { recursive: true, force: true }); mkdirSync(home, { recursive: true });
      const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! }, state = emptyReviewLoopState();
      for (const [i, run] of runs.entries()) {
        const at = new Date(NOW - run.min * MIN), pr = 49000 + i;
        ok(requestReview(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, at).ok);
        ok(recordReviewResult(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: run.reviewer, reviewed: run.end === 'done', verdict: run.end === 'done' ? 'warn' : null,
          ...(run.end === 'refused' ? { refused: 'reviewer-mix-head-changed' } : {}), ...(run.end === 'overload' ? { overload: true } : {}),
          failed: run.end === 'failed' || run.end === 'overload', failureReason: run.end === 'done' ? null : run.end === 'refused' ? 'reviewer-mix-head-changed' : 'the reviewer gave no answer' }, at).ok);
        (state.picks as { at: string; pr: number; reviewer: string }[]).push({ at: at.toISOString(), pr, reviewer: run.reviewer });
        if (run.end !== 'done') (state.headRuns ??= {})[`${pr}@${HEAD}`] = { n: 3, at: at.toISOString() };
      }
      ok(writeReviewLoopState(home, state));
      const pull = reviewerSwapLever(liveReviewSwapPorts(root, outside))({} as never, new Date(NOW));
      const out = Object.keys(readReviewLoopState(home).overload).sort();
      return { root, home, pull, out };
    };
    const moved = [55, 50, 41, 40].map(min => ({ reviewer: a, min, end: 'refused' as const }));
    const measured = world('measured', [...moved, { reviewer: b, min: 30, end: 'refused' }, { reviewer: a, min: 20, end: 'done' }, { reviewer: b, min: 18, end: 'done' }]);
    deepStrictEqual([measured.pull.ok, measured.out], [false, []], measured.pull.why);
    // Failed runs are the failure streak's business, not an overload. Overload answers take a reviewer out, and only it, until it answers.
    deepStrictEqual(world('failed-only', [{ reviewer: b, min: 90, end: 'done' }, { reviewer: a, min: 30, end: 'failed' }, { reviewer: a, min: 20, end: 'failed' }]).out, []);
    const failing: Run[] = [{ reviewer: a, min: 30, end: 'overload' }, { reviewer: a, min: 20, end: 'overload' }, { reviewer: b, min: 10, end: 'done' }];
    deepStrictEqual(world('failing', failing).out, [a]);
    deepStrictEqual(world('answered', [...failing, { reviewer: a, min: 5, end: 'done' }]).out, []);
    // Both working reviewers are overloaded: one leaves, one stays. A reviewer that has answered nobody all day does not count as «another one».
    const both = world('both', [{ reviewer: a, min: 130, end: 'done' }, { reviewer: b, min: 120, end: 'done' }, ...failing.slice(0, 2), { reviewer: b, min: 12, end: 'overload' }, { reviewer: b, min: 11, end: 'overload' }]);
    deepStrictEqual([both.pull.ok, both.out.length], [true, 1], both.pull.why);
    // The other one is signed in but has answered nobody all day.
    const mute = world('mute', failing.slice(0, 2)); deepStrictEqual([mute.pull.ok, mute.out], [false, []], mute.pull.why);
    // The other one answered this morning but has no account now: nobody is left to swap to, whichever lever looks.
    const alone = world('alone', failing, facts(null)); deepStrictEqual([alone.pull.ok, alone.out], [false, []], alone.pull.why);
    const queued = (at: ReturnType<typeof world>, outside: ReturnType<typeof facts>) => {
      ok(writeReviewLoopState(at.home, { ...readReviewLoopState(at.home), overload: {} }));
      liveReviewQueuedRefire(at.root, outside, () => ({ aux: { review_queued_oldest: ['49001@aaaaaaaaaaaa:90m'] } }) as never).pull({ now: new Date(NOW), flow: { kpi: 'review', value: 1, target: 0 } } as never);
      return Object.keys(readReviewLoopState(at.home).overload);
    };
    deepStrictEqual([queued(alone, facts(null)), queued(alone, facts())], [[], [a]]);
    // Nothing starts for ten minutes after the swap: the reviewer is back by itself. One start keeps it out for the whole cool-down.
    const swapped = world('swapped', failing), policies = (parse(readFileSync(join(process.cwd(), 'graphs/loop-agents/review-loop/agent.yaml'), 'utf8')) as { policies: Record<string, number> }).policies;
    const policy = reviewLoopPolicy(name => policies[name]!), outAt = (min: number, state = readReviewLoopState(swapped.home)) => [...overloadedNow(state, policy, new Date(NOW + min * MIN))];
    deepStrictEqual([outAt(9), outAt(10)], [[a], []]);
    const started = readReviewLoopState(swapped.home); (started.picks as { at: string; pr: number; reviewer: string }[]).push({ at: new Date(NOW + 3 * MIN).toISOString(), pr: 1, reviewer: b });
    deepStrictEqual([outAt(10, started), outAt(29, started), outAt(30, started)], [[a], [a], []]);
    // The first start came one minute after the ten: the swap had already ended itself and stays ended.
    const late = readReviewLoopState(swapped.home); (late.picks as { at: string; pr: number; reviewer: string }[]).push({ at: new Date(NOW + 11 * MIN).toISOString(), pr: 1, reviewer: b });
    deepStrictEqual([outAt(9, late), outAt(12, late)], [[a], []]);
    // GitHub's limit on our own reads is not the reviewer's overload; the provider's own words are.
    const ended = (logTail: string) => runState({ pr: 1, head: HEAD, reviewer: 'terra', token: null, pid: null, startedAt: new Date(NOW).toISOString(), attempt: 1, log: '' }, { alive: false, result: null, logTail, now: new Date(NOW), policy });
    deepStrictEqual([ended('GitHub: API rate limit exceeded\nexit 1'), ended('gh-governor: GraphQL 429'), ended('GitHub API error\nrate limit exceeded'), ended('{"failureReason":"GitHub API error: rate limit exceeded"}'),
      ended('model overloaded, try again'), ended('gh ok\n{"failureReason":"terra: 429 too many requests"}')], ['failed', 'failed', 'failed', 'failed', 'overload', 'overload']);
    // A review ledger nobody can read blames nobody.
    const blind = world('blind', failing); writeReviewLoopState(blind.home, emptyReviewLoopState());
    rmSync(join(blind.root, 'stage-ledger'), { recursive: true, force: true }); writeFileSync(join(blind.root, 'stage-ledger'), 'not a folder');
    deepStrictEqual([reviewerSwapLever(liveReviewSwapPorts(blind.root, facts()))({} as never, new Date(NOW)).ok, readReviewLoopState(blind.home).overload], [false, {}]);
    return { ok: true };
  },
}];
