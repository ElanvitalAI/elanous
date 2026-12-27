// REVIEWER-ZERO-RESULTS-3 — an 80 percent limit halt is recorded as a normal stop
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { requestReview, assignReview } from '../../../kit/stage-ledger/review.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { llmAllocationPaths } from '../../../kit/llm-allocation/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEWER-ZERO-RESULTS-3',
    title: 'an 80 percent limit halt is recorded as a normal stop',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'review-zero-3-'));
      try {
        const card = loadCard('review-loop');
        const policy = loadReviewMixPolicy();
        const single = { ...policy, mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 0, 'agy-claude': 0, grok: 0 } };
        const startTime = new Date('2026-12-21T00:00:00Z');
        const head = 'b'.repeat(40);
        const alerts: string[] = [];
        const blocked = { 'claude-acp': '80% cap reached' };
        const allocationPath = llmAllocationPaths(stateRoot).snapshotPath;
        mkdirSync(join(stateRoot, 'llm-allocation'), { recursive: true });
        const liveRouting = liveReviewLoopDeps({ stateRoot, card }).reviewerZeroRouting!;
        const body = createReviewLoopBody({ stateRoot, card }, {
          landRows: () => [{ at: startTime.toISOString(), pr: 11, head, event: 'decision', cls: 'review-required' }],
          decide: pr => decideReviewer({ pr, policy: single, signals: null }),
          reviewerZeroRouting: liveRouting,
          freeSlots: () => 1, result: () => null, alive: () => true, logTail: () => '',
          start: () => ({ ok: true, token: 'one', pid: 12346 }),
          release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true,
          post: (_key, _to, message) => { alerts.push(message); return 1; },
        });
        let lastFacts: readonly string[] = [];
        const tick = (now: Date) => withPolicies(card.policies, async () => {
          writeFileSync(allocationPath, JSON.stringify({
            schema: 'llm-allocation/v1',
            writtenBy: 'GUARDIAN',
            writtenAt: now.toISOString(),
            reviewRouting: { mix: single.mix, blocked, forbid: ['glm'], whenBlocked: [], activeClaudeAccount: null },
          }));
          const context = { now, card } as BodyCtx;
          const obs = await body.observe(context) as Observation;
          lastFacts = obs.facts;
          for (const action of body.plan(obs, context)) {
            await body.actions[action.action]!.run(action.target ?? '', { ...context, obs, by: 'sim' });
          }
        });

        const io = liveReviewIo(stateRoot);
        if (!io) return simWorldFailure('review ledger policy unavailable', 'missing review ledger policy');
        const entry = { pr: 11, head, actor: card.address, via: 'review-loop' as const };
        if (!requestReview(io, entry, startTime).ok || !assignReview(io, { ...entry, reviewer: 'claude-acp', slotToken: null }, startTime).ok) {
          return simWorldFailure('failed to seed 80%-halted reviewer assignment', 'ledger seed failed');
        }

        await tick(new Date('2026-12-21T03:00:00Z'));
        await tick(new Date('2026-12-21T03:01:00Z'));

        const incidentPath = join(agentHome(stateRoot, 'review-loop'), 'reviewer-zero-results.json');
        if (!existsSync(incidentPath)) {
          return simWorldFailure('missing incident state file', JSON.stringify({ lastFacts, alerts }));
        }
        const stopped = JSON.parse(readFileSync(incidentPath, 'utf8'));
        ctx.recorder.event('reviewer-zero-results-3', {
          alerts,
          status: stopped['claude-acp']?.status,
          reason: stopped['claude-acp']?.reason,
        });

        if (alerts.length !== 0) {
          return simWorldFailure('80% cap halt must not raise a zero-results alert', JSON.stringify({ alerts }));
        }
        if (stopped['claude-acp']?.status !== 'normal-stop' || stopped['claude-acp']?.reason !== '80% cap reached') {
          return simWorldFailure('80% cap halt was not recorded as normal-stop', JSON.stringify(stopped));
        }
        if (!lastFacts.includes('claude-acp: normal stop — 80% cap reached')) {
          return simWorldFailure('observation facts missing normal stop line', JSON.stringify(lastFacts));
        }
        if (lastFacts.filter(fact => fact === 'claude-acp: normal stop — 80% cap reached').length !== 1 ||
            !lastFacts[0]?.startsWith('review-required ') ||
            !lastFacts.some(fact => fact.startsWith('Review rounds per PR:') || fact.startsWith('Review round KPI unavailable:'))) {
          return simWorldFailure('review observations must preserve queue order, rounds KPI and one normal stop', JSON.stringify(lastFacts));
        }
        return { ok: true };
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
