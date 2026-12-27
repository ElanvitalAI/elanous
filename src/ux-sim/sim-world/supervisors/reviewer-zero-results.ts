// REVIEWER-ZERO-RESULTS-1: exercise the real review loop with one started review and no result.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { requestReview, assignReview, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { llmAllocationPaths } from '../../../kit/llm-allocation/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as capScenarios } from './reviewer-zero-results-3.js';

const scenario: SimWorldScenario = {
  id: 'REVIEWER-ZERO-RESULTS-1',
  title: 'one assigned reviewer with zero results raises one reasoned alert',
  async run(ctx) {
    const stateRoot = mkdtempSync(join(ctx.universeRoot, 'review-zero-'));
    try {
      const card = loadCard('review-loop');
      const policy = loadReviewMixPolicy();
      const single = { ...policy, mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 0, 'agy-claude': 0, grok: 0 } };
      const startTime = new Date('2026-12-21T00:00:00Z');
      const head = 'a'.repeat(40);
      const alerts: string[] = [];
      const blocked = { 'gemini-acp': '80% cap reached', glm: 'forbidden' };
      const allocationPath = llmAllocationPaths(stateRoot).snapshotPath;
      mkdirSync(join(stateRoot, 'llm-allocation'), { recursive: true });
      const liveRouting = liveReviewLoopDeps({ stateRoot, card }).reviewerZeroRouting!;
      let started = 0;
      const body = createReviewLoopBody({ stateRoot, card }, {
        landRows: () => [{ at: startTime.toISOString(), pr: 1, head, event: 'decision', cls: 'review-required' }],
        decide: pr => decideReviewer({ pr, policy: single, signals: null }),
        reviewerZeroRouting: liveRouting,
        freeSlots: () => 1, result: () => null, alive: () => true, logTail: () => '{"failureReason":"synthetic timeout"}',
        start: () => { started++; return { ok: true, token: 'one', pid: 12345 }; },
        release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true,
        post: (_key, _to, message) => { alerts.push(message); return 1; },
      });
      const tick = (now: Date) => withPolicies(card.policies, async () => {
        // Guardian is an external producer for this loop; exercise the real allocation reader on its snapshot.
        writeFileSync(allocationPath, JSON.stringify({ schema: 'llm-allocation/v1', writtenBy: 'GUARDIAN', writtenAt: now.toISOString(),
          reviewRouting: { mix: single.mix, blocked, forbid: ['glm'], whenBlocked: [], activeClaudeAccount: null } }));
        const context = { now, card } as BodyCtx;
        const obs = await body.observe(context) as Observation;
        for (const action of body.plan(obs, context)) {
          await body.actions[action.action]!.run(action.target ?? '', { ...context, obs, by: 'sim' });
        }
      });
      await tick(startTime);
      const io = liveReviewIo(stateRoot);
      if (!io) return { ok: false, diff: 'review ledger policy unavailable' };
      for (const [pr, reviewer] of [[2, 'gemini-acp'], [3, 'glm']] as const) {
        const entry = { pr, head, actor: card.address, via: 'review-loop' as const };
        if (!requestReview(io, entry, startTime).ok || !assignReview(io, { ...entry, reviewer, slotToken: null }, startTime).ok) {
          return { ok: false, diff: 'failed to seed blocked reviewer assignment' };
        }
      }
      await tick(new Date('2026-12-21T03:00:00Z'));
      await tick(new Date('2026-12-21T03:01:00Z'));
      ctx.recorder.event('reviewer-zero-results', { started, alerts });
      if (started !== 1 || alerts.length !== 1 || !/claude/i.test(alerts[0] ?? '') || !/3/.test(alerts[0] ?? '') || !/timeout/i.test(alerts[0] ?? '')) {
        return { ok: false, reason: 'expected one reasoned three-hour alert after one start', diff: JSON.stringify({ started, alerts }) };
      }
      const incidentPath = join(agentHome(stateRoot, 'review-loop'), 'reviewer-zero-results.json');
      const stopped = JSON.parse(readFileSync(incidentPath, 'utf8'));
      ctx.recorder.event('reviewer-zero-results-normal-stops', { capped: stopped['gemini-acp'], forbidden: stopped.glm });
      for (const reviewer of ['gemini-acp', 'glm'] as const) {
        const observed = stopped[reviewer]?.status ?? 'missing';
        if (observed !== 'normal-stop') {
          return { ok: false, reason: `${reviewer}: expected normal-stop, observed ${observed}`, diff: `${reviewer}: expected normal-stop, observed ${observed}; state=${JSON.stringify(stopped)}` };
        }
      }
      if (stopped['gemini-acp']?.status !== 'normal-stop' || stopped.glm?.status !== 'normal-stop') {
        return { ok: false, reason: 'blocked reviewers were not recorded as normal stops', diff: JSON.stringify(stopped) };
      }
      const result = recordReviewResult(io, { pr: 1, head, actor: card.address, via: 'review-loop', reviewer: 'claude-acp', reviewed: true, verdict: 'PASS' }, new Date('2026-12-21T03:02:00Z'));
      if (!result.ok) return { ok: false, diff: `could not record review result: ${result.reason}` };
      await tick(new Date('2026-12-21T03:03:00Z'));
      const closed = JSON.parse(readFileSync(incidentPath, 'utf8'));
      if (closed['claude-acp']?.status !== 'closed' || alerts.length !== 1) {
        return { ok: false, reason: 'result did not close the alert', diff: JSON.stringify({ closed, alerts }) };
      }
      return { ok: true };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'REVIEWER-ZERO-RESULTS-2', title: 'start events without a result still raise the zero-result alert' },
  {
    ...scenario,
    id: 'REVIEWER-ZERO-RESULTS-3',
    title: '80% capped and forbidden reviewers are recorded as normal stops',
    async run(ctx) {
      const capResult = await capScenarios[0]!.run(ctx);
      if (!capResult.ok) return capResult;
      return scenario.run(ctx);
    },
  },
  { ...scenario, id: 'REVIEWER-ZERO-RESULTS', title: 'reviewer zero-results alert lifecycle' },
];
