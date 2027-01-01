// REVIEWER-ZERO-RESULTS-5 — a later result closes the zero-result alert
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { llmAllocationPaths } from '../../../kit/llm-allocation/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEWER-ZERO-RESULTS-5',
    title: 'a later result closes the zero-result alert',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'review-zero-5-'));
      try {
        const card = loadCard('review-loop');
        const policy = loadReviewMixPolicy();
        const single = { ...policy, mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 0, 'agy-claude': 0, grok: 0 } };
        const startTime = new Date('2026-12-21T00:00:00Z');
        const head = 'b'.repeat(40);
        const alerts: string[] = [];
        const allocationPath = llmAllocationPaths(stateRoot).snapshotPath;
        mkdirSync(join(stateRoot, 'llm-allocation'), { recursive: true });
        const liveRouting = liveReviewLoopDeps({ stateRoot, card }).reviewerZeroRouting!;
        let started = 0;
        const body = createReviewLoopBody({ stateRoot, card }, {
          landRows: () => [{ at: startTime.toISOString(), pr: 11, head, event: 'decision', cls: 'review-required' }],
          decide: pr => decideReviewer({ pr, policy: single, signals: null }),
          reviewerZeroRouting: liveRouting,
          freeSlots: () => 1,
          result: () => null,
          alive: () => true,
          logTail: () => '{"failureReason":"synthetic timeout"}',
          start: () => { started++; return { ok: true, token: 'five', pid: 54321 }; },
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
            reviewRouting: { mix: single.mix, blocked: {}, forbid: ['glm'], whenBlocked: [], activeClaudeAccount: null },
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

        await tick(new Date('2026-12-21T03:00:00Z'));
        const incidentPath = join(agentHome(stateRoot, 'review-loop'), 'reviewer-zero-results.json');
        const opened = JSON.parse(readFileSync(incidentPath, 'utf8'));
        if (started !== 1 || alerts.length !== 1 || opened['claude-acp']?.status !== 'open') {
          return simWorldFailure('expected open zero-result alert after 3h', JSON.stringify({ started, alerts, opened }));
        }

        const failedResult = recordReviewResult(io, {
          pr: 11,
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
          pr: 11,
          head,
          actor: card.address,
          via: 'review-loop',
          reviewer: 'claude-acp',
          reviewed: true,
          verdict: 'PASS',
        }, new Date('2026-12-21T03:02:00Z'));
        if (!reviewedResult.ok) return simWorldFailure('failed to record reviewed result', reviewedResult.reason ?? '');

        const closeObs = await tick(new Date('2026-12-21T03:03:00Z'));
        const closed = JSON.parse(readFileSync(incidentPath, 'utf8'));
        const closedFact = closeObs.facts.some(f => f === 'claude-acp: zero-results incident closed — review result recorded');
        if (closed['claude-acp']?.status !== 'closed' || closed['claude-acp']?.reason !== 'review result recorded' || !closedFact || alerts.length !== 1) {
          return simWorldFailure('reviewed result did not close the open alert', JSON.stringify({ closed, facts: closeObs.facts, alerts }));
        }

        await tick(new Date('2026-12-21T03:04:00Z'));
        const after = JSON.parse(readFileSync(incidentPath, 'utf8'));
        ctx.recorder.event('reviewer-zero-results-5', { started, alerts: alerts.length, status: after['claude-acp']?.status });
        if (after['claude-acp']?.status !== 'closed' || alerts.length !== 1) {
          return simWorldFailure('closed alert did not stay closed on subsequent tick', JSON.stringify({ after, alerts }));
        }

        return { ok: true };
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
