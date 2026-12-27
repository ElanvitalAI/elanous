// CORE-FINDING-50656 — runState preserves multiline error provenance across intervening lines
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { liveReviewSwapPorts, reviewerSwapLever } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { emptyReviewLoopState, overloadedNow, readReviewLoopState, reviewLoopPolicy, runState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveReviewDecision } from '../../../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T07:50:31.299Z');
const MIN = 60_000;
const HEAD = 'b'.repeat(40);

const reviewFacts = (now: number) => ({
  now,
  allocation: { mix: { ...loadReviewMixPolicy().mix, terra: 1, 'claude-acp': 1, 'gemini-acp': 0, 'agy-claude': 0, grok: 0 }, claudeAccount: 'sim', claudeHome: null },
  grokQuota: {
    timestamp: () => now,
    cached: () => 'unknown' as const,
    accountCapPercent: () => 100,
    rows: () => ['claude', 'codex'].map(provider => ({ provider, account: 'sim', status: 'ok', usedPercent: 10 })),
  },
  codexLevel: () => 'L0' as const,
  geminiBlocked: () => null,
  grokUsable: () => false,
  failing: () => ({}),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-50656',
    title: 'runState preserves multiline error provenance across intervening lines',
    async run(ctx) {
      const policy = reviewLoopPolicy(name => ({
        overload_streak_max: 2,
        overload_cool_min: 30,
        no_result_min: 15,
        retry_max: 1,
        retry_expire_min: 60,
        same_head_run_max: 3,
        review_waiting_max: 0,
        train_request_max_age_min: 720,
      } as Record<string, number>)[name] ?? 1);

      const classify = (logTail: string) => runState(
        { pr: 1, head: HEAD, reviewer: 'terra', token: null, pid: null, startedAt: new Date(NOW).toISOString(), attempt: 1, log: '' },
        { alive: false, result: null, logTail, now: new Date(NOW), policy },
      );

      // 1. Multiline GitHub / internal errors with intervening lines must stay 'failed', never 'overload'.
      const githubMultiline = 'GitHub API error\nrequest failed\nrate limit exceeded';
      const ghGovernorMultiline = 'gh-governor: GraphQL 429\nretrying after backoff\nrate limit exceeded';
      const unnamedLimit = 'rate limit exceeded';
      const providerMultiline = 'Codex API error\nrequest failed\nrate limit exceeded';
      const providerDirect = 'anthropic: 429 too many requests';
      const providerWire = 'error 529 overloaded_error';

      deepStrictEqual(
        [
          classify(githubMultiline),
          classify('GitHub API error\nrate limit exceeded'),
          classify(ghGovernorMultiline),
          classify(unnamedLimit),
          classify(providerMultiline),
          classify(providerDirect),
          classify(providerWire),
        ],
        ['failed', 'failed', 'failed', 'failed', 'overload', 'overload', 'overload'],
      );
      ctx.recorder.event('classify', { githubMultiline: 'failed', providerMultiline: 'overload' });

      // 2. Drive the shipped supervisorTick + createReviewLoopBody entry point with dead runs.
      const runSupervisorDeadLog = async (name: string, logTail: string) => {
        const root = join(ctx.universeRoot, name);
        const home = join(root, 'loop-agents', 'review-loop');
        rmSync(root, { recursive: true, force: true });
        mkdirSync(home, { recursive: true });
        const card = loadCard('review-loop');
        const state = emptyReviewLoopState();
        state.runs.push({
          pr: 50656,
          head: HEAD,
          reviewer: 'terra',
          token: 'sim-50656',
          pid: 50656,
          startedAt: new Date(NOW - MIN).toISOString(),
          attempt: 1,
          log: 'sim.log',
        });
        ok(writeReviewLoopState(home, state));
        const outside = reviewFacts(NOW);
        const deps: ReviewLoopDeps = {
          landRows: () => [],
          landQueueP0: () => new Set(),
          decide: n => liveReviewDecision(n, { ...outside, stateRoot: root }),
          freeSlots: () => 8,
          result: () => null,
          alive: () => false,
          logTail: () => logTail,
          start: () => ({ ok: true, token: 'sim', pid: 1 }),
          release: () => {},
          heartbeat: () => {},
          stop: () => true,
          writeTriage: () => true,
          post: () => null,
        };
        const body = createReviewLoopBody({ stateRoot: root, card }, deps);
        await supervisorTick(
          card,
          body,
          { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null },
          new Date(NOW),
          root,
        );
        return readReviewLoopState(home).overload;
      };

      const ghOverload = await runSupervisorDeadLog('sup-github-multiline', githubMultiline);
      deepStrictEqual(ghOverload, {});

      const codexOverload = await runSupervisorDeadLog('sup-codex-multiline', providerMultiline);
      deepStrictEqual(Object.keys(codexOverload), ['terra']);
      deepStrictEqual(codexOverload.terra?.streak, 1);

      // 3. Drive reviewerSwapLever with ledger rows classified via runState.
      const runSwapWorld = (name: string, logTail: string) => {
        const root = join(ctx.universeRoot, name);
        const home = join(root, 'loop-agents', 'review-loop');
        rmSync(root, { recursive: true, force: true });
        mkdirSync(home, { recursive: true });
        const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
        const state = emptyReviewLoopState();
        const runs = [
          { reviewer: 'claude-acp', min: 90, end: 'done' as const },
          ...[30, 20, 10].map(min => ({
            reviewer: 'terra',
            min,
            end: classify(logTail) === 'overload' ? ('overload' as const) : ('failed' as const),
          })),
        ];
        for (const [i, run] of runs.entries()) {
          const at = new Date(NOW - run.min * MIN);
          const pr = 51000 + i;
          ok(requestReview(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, at).ok);
          ok(recordReviewResult(io, {
            pr,
            head: HEAD,
            actor: 'REVIEW-LOOP',
            via: 'review-loop',
            reviewer: run.reviewer,
            reviewed: run.end === 'done',
            verdict: run.end === 'done' ? 'warn' : null,
            ...(run.end === 'overload' ? { overload: true } : {}),
            failed: run.end !== 'done',
            failureReason: run.end === 'done' ? null : 'the reviewer gave no answer',
          }, at).ok);
          (state.picks as { at: string; pr: number; reviewer: string }[]).push({ at: at.toISOString(), pr, reviewer: run.reviewer });
        }
        ok(writeReviewLoopState(home, state));
        const outside = reviewFacts(NOW);
        reviewerSwapLever(liveReviewSwapPorts(root, outside))({} as never, new Date(NOW));
        const finalState = readReviewLoopState(home);
        return [...overloadedNow(finalState, policy, new Date(NOW), liveReviewDecision(1, { ...outside, stateRoot: root }))].sort();
      };

      deepStrictEqual(runSwapWorld('swap-github-multiline', githubMultiline), []);
      deepStrictEqual(runSwapWorld('swap-codex-multiline', providerMultiline), ['terra']);

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
