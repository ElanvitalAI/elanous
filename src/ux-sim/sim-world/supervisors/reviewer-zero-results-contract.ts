// REVIEWER-ZERO-RESULTS: contract scene covering one-time zero-result alert on start, normal stops for blocked reviewers, non-closure on unreviewed results, and closure on a reviewed result.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { assignReview, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { llmAllocationPaths } from '../../../kit/llm-allocation/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEWER-ZERO-RESULTS-CONTRACT',
    title: 'one reviewer alerts once without results, blocked reviewers record normal stops, and a later result closes the alert',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'review-zero-contract-'));
      try {
        const card = loadCard('review-loop');
        const policy = loadReviewMixPolicy();
        const single = { ...policy, mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 0, 'agy-claude': 0, grok: 0 } };
        const startTime = new Date('2026-12-21T00:00:00Z');
        const head = 'c'.repeat(40);
        const alerts: string[] = [];
        const blocked = { 'gemini-acp': '80% cap reached', glm: 'forbidden' };
        const allocationPath = llmAllocationPaths(stateRoot).snapshotPath;
        mkdirSync(join(stateRoot, 'llm-allocation'), { recursive: true });
        const liveRouting = liveReviewLoopDeps({ stateRoot, card }).reviewerZeroRouting!;
        let started = 0;
        const body = createReviewLoopBody({ stateRoot, card }, {
          landRows: () => [{ at: startTime.toISOString(), pr: 21, head, event: 'decision', cls: 'review-required' }],
          decide: pr => decideReviewer({ pr, policy: single, signals: null }),
          reviewerZeroRouting: liveRouting,
          freeSlots: () => 1,
          result: () => null,
          alive: () => true,
          logTail: () => '{"failureReason":"synthetic timeout"}',
          start: () => { started++; return { ok: true, token: 'contract', pid: 67890 }; },
          release() {},
          heartbeat() {},
          stop: () => true,
          writeTriage: () => true,
          post: (_key, _to, message) => { alerts.push(message); return 1; },
        });
        const tick = (now: Date) => withPolicies(card.policies, async () => {
          writeFileSync(allocationPath, JSON.stringify({
            schema: 'llm-allocation/v1',
            writtenBy: 'GUARDIAN',
            writtenAt: now.toISOString(),
            reviewRouting: { mix: single.mix, blocked, forbid: ['glm'], whenBlocked: [], activeClaudeAccount: null },
          }));
          const context = { now, card } as BodyCtx;
          const obs = await body.observe(context) as Observation;
          for (const action of body.plan(obs, context)) {
            await body.actions[action.action]!.run(action.target ?? '', { ...context, obs, by: 'sim' });
          }
          return obs;
        });

        await tick(startTime);
        const io = liveReviewIo(stateRoot);
        if (!io) return simWorldFailure('review ledger policy unavailable', 'missing liveReviewIo');
        for (const [pr, reviewer] of [[22, 'gemini-acp'], [23, 'glm']] as const) {
          const entry = { pr, head, actor: card.address, via: 'review-loop' as const };
          if (!requestReview(io, entry, startTime).ok || !assignReview(io, { ...entry, reviewer, slotToken: null }, startTime).ok) {
            return simWorldFailure('failed to seed blocked reviewer assignment', `${pr}:${reviewer}`);
          }
        }

        await tick(new Date('2026-12-21T03:00:00Z'));
        await tick(new Date('2026-12-21T03:01:00Z'));
        ctx.recorder.event('reviewer-zero-results', { started, alerts });
        if (started !== 1 || alerts.length !== 1 || !/claude/i.test(alerts[0] ?? '') || !/3/.test(alerts[0] ?? '') || !/timeout/i.test(alerts[0] ?? '')) {
          return simWorldFailure('expected one reasoned three-hour alert after one start', JSON.stringify({ started, alerts }));
        }

        const incidentPath = join(agentHome(stateRoot, 'review-loop'), 'reviewer-zero-results.json');
        const stopped = JSON.parse(readFileSync(incidentPath, 'utf8'));
        if (stopped['gemini-acp']?.status !== 'normal-stop' || stopped.glm?.status !== 'normal-stop' || stopped['claude-acp']?.status !== 'open') {
          return simWorldFailure('blocked reviewers were not recorded as normal stops or claude-acp not open', JSON.stringify(stopped));
        }

        const failedResult = recordReviewResult(io, {
          pr: 21,
          head,
          actor: card.address,
          via: 'review-loop',
          reviewer: 'claude-acp',
          reviewed: false,
          verdict: null,
          failureReason: 'transient error',
        }, new Date('2026-12-21T03:01:30Z'));
        if (!failedResult.ok) return simWorldFailure('failed to record non-reviewed result', failedResult.reason ?? '');

        await tick(new Date('2026-12-21T03:01:45Z'));
        const stillOpen = JSON.parse(readFileSync(incidentPath, 'utf8'));
        if (stillOpen['claude-acp']?.status !== 'open' || alerts.length !== 1) {
          return simWorldFailure('non-reviewed result must not close the open alert', JSON.stringify({ stillOpen, alerts }));
        }

        const reviewedResult = recordReviewResult(io, {
          pr: 21,
          head,
          actor: card.address,
          via: 'review-loop',
          reviewer: 'claude-acp',
          reviewed: true,
          verdict: 'PASS',
        }, new Date('2026-12-21T03:02:00Z'));
        if (!reviewedResult.ok) return simWorldFailure('could not record review result', reviewedResult.reason ?? '');

        const closeObs = await tick(new Date('2026-12-21T03:03:00Z'));
        const closed = JSON.parse(readFileSync(incidentPath, 'utf8'));
        const closedFact = closeObs.facts.some(f => f === 'claude-acp: zero-results incident closed — review result recorded');
        if (closed['claude-acp']?.status !== 'closed' || !closedFact || alerts.length !== 1) {
          return simWorldFailure('result did not close the alert', JSON.stringify({ closed, facts: closeObs.facts, alerts }));
        }

        return { ok: true };
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
