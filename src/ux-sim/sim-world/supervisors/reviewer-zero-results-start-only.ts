// REVIEWER-ZERO-RESULTS-START-ONLY — start events without a result still raise the zero-result alert
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { requestReview, startReviewRun } from '../../../kit/stage-ledger/review.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { llmAllocationPaths } from '../../../kit/llm-allocation/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEWER-ZERO-RESULTS-START-ONLY',
    title: 'start events without a result still raise the zero-result alert',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'review-zero-start-'));
      try {
        const card = loadCard('review-loop');
        const policy = loadReviewMixPolicy();
        const single = { ...policy, mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 0, 'agy-claude': 0, grok: 0 } };
        const startTime = new Date('2026-12-21T00:00:00Z');
        const head = 'b'.repeat(40);
        const alerts: string[] = [];
        const allocationPath = llmAllocationPaths(stateRoot).snapshotPath;
        mkdirSync(join(stateRoot, 'llm-allocation'), { recursive: true });
        const io = liveReviewIo(stateRoot);
        if (!io) return simWorldFailure('review ledger policy unavailable', 'review ledger policy unavailable');
        const entry = { pr: 11, head, actor: card.address, via: 'review-loop' as const };
        if (!requestReview(io, entry, startTime).ok) {
          return simWorldFailure('failed to seed review request', 'requestReview failed');
        }
        if (!startReviewRun(io, { ...entry, reviewer: 'claude-acp', slotToken: 'slot-1', pid: 23456 }, startTime).ok) {
          return simWorldFailure('failed to seed start event', 'startReviewRun failed');
        }
        const liveRouting = liveReviewLoopDeps({ stateRoot, card }).reviewerZeroRouting!;
        const body = createReviewLoopBody({ stateRoot, card }, {
          landRows: () => [{ at: startTime.toISOString(), pr: 11, head, event: 'decision', cls: 'review-required' }],
          decide: pr => decideReviewer({ pr, policy: single, signals: null }),
          reviewerZeroRouting: liveRouting,
          freeSlots: () => 0,
          result: () => null,
          alive: () => true,
          logTail: () => '{"failureReason":"start without result timeout"}',
          start: () => ({ ok: false, why: 'no free slots' }),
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
        });
        await tick(new Date('2026-12-21T02:59:59Z'));
        if (alerts.slice().length !== 0) {
          return simWorldFailure('unexpected alert before window expiry', JSON.stringify({ alerts }));
        }
        await tick(new Date('2026-12-21T03:00:00Z'));
        await tick(new Date('2026-12-21T03:01:00Z'));
        ctx.recorder.event('reviewer-zero-results-start-only', { alerts });
        if (alerts.length !== 1 || !/claude-acp/.test(alerts[0] ?? '') || !/3\.0 hours/.test(alerts[0] ?? '')) {
          return simWorldFailure('expected one three-hour zero-result alert for start event without result', JSON.stringify({ alerts }));
        }
        const incidentPath = join(agentHome(stateRoot, 'review-loop'), 'reviewer-zero-results.json');
        const state = JSON.parse(readFileSync(incidentPath, 'utf8'));
        if (state['claude-acp']?.status !== 'open') {
          return simWorldFailure('start-only zero-result incident was not opened', JSON.stringify(state));
        }
        return { ok: true };
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
