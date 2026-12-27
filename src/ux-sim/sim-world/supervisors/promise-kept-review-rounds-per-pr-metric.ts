// PROMISE-KEPT-REVIEW-ROUNDS-PER-PR-METRIC — promise-kept supervisor proof for the live review-loop KPI.
// The existing REVIEW-ROUNDS-PER-PR-METRIC scene remains the edge/core and delta-round proof; this scene adds the shipped
// stage-ledger tick, including the same-tick decision rows required for every PR above three review rounds.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runReviewLoopTick, liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { projectReviewLedger, readReviewRoundStats, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { reviewRound, simWorldScenarios as existing } from './review-rounds-per-pr-metric.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-12T04:00:00.000Z');
const TICK = 'promise-kept-review-rounds-tick-1';
const heads = (pr: number, round: number): string => `${pr.toString(16)}${round.toString(16)}`.repeat(40).slice(0, 40);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-REVIEW-ROUNDS-PER-PR-METRIC',
  title: 'Live review-loop measures PR round p50/p90/max and records same-tick over-three-round decisions',
  async run(ctx) {
    const prior = await existing[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = mkdtempSync(join(ctx.universeRoot, 'promise-review-rounds-'));
    try {
      const io = liveReviewIo(root);
      if (!io) return fail('review-live-entry-unavailable', 'liveReviewIo returned null');
      const roundsByPr = new Map([[7001, 1], [7002, 3], [7003, 4], [7004, 6], [7005, 3]]);
      for (const [pr, count] of roundsByPr) {
        for (let round = 1; round <= count; round += 1) {
          const h = heads(pr, round);
          const written = recordReviewResult(io, {
            pr,
            head: h,
            actor: 'SIM',
            via: 'self-review',
            reviewer: 'terra',
            reviewed: true,
            verdict: 'fail',
            disposition: 'author-card',
            must: [`core contract finding ${round}`],
            findings: [{ text: `core contract finding ${round}`, class: 'core' }],
            securityFindings: [],
            coreClear: undefined,
            securityClear: true,
          }, new Date(NOW.getTime() + round * 1_000 + pr));
          if (!written.ok) return fail('fixture-review-write-failed', `PR ${pr} round ${round}: ${written.reason}`);
        }
      }

      // The actual REVIEW-LOOP observation must measure the ledger and write
      // every over-three decision during this tick, even with no queued work.
      const card = loadCard('review-loop');
      const deps: ReviewLoopDeps = {
        landRows: () => [], decide: () => { throw new Error('unexpected review dispatch'); },
        freeSlots: () => 0, result: () => null, alive: () => false, logTail: () => '',
        start: () => ({ ok: false, why: 'no dispatch expected' }), release: () => {}, heartbeat: () => {},
        stop: () => true, writeTriage: () => false, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot: root, card }, deps);
      const observation = await withPolicies(card.policies, async () => body.observe({ now: NOW, card } as never));
      if (!observation.facts.some(line => line.includes('p50 3 · p90 6 · max 6 · over three 2 · decisions 2'))) {
        return fail('live-loop-kpi-missing', JSON.stringify(observation.facts));
      }
      const tickRows = io.store.read();
      if (!tickRows.ok) return fail('live-loop-ledger-unreadable', tickRows.error ?? 'unknown');
      const tickPrs = tickRows.rows.filter(row => row.meta?.roundDecisionTick === NOW.toISOString()).map(row => row.meta?.pr).sort();
      if (JSON.stringify(tickPrs) !== JSON.stringify([7003, 7004])) return fail('live-loop-decisions-missing', JSON.stringify(tickPrs));

      // Enter the shipped CLI review door. The fourth head must trigger the
      // live tick itself, rather than the scene writing its expected decision.
      const result = await reviewRound(root, 7005, heads(7005, 4), {
        verdict: 'fail', mustFix: ['parser returns wrong result on core case 4'], shouldFix: [], reviewed: true,
      }, []);
      if (!result.saved) return fail('live-review-door-failed', result.errors);
      const liveRead = io.store.read();
      if (!liveRead.ok) return fail('live-review-door-ledger-unreadable', liveRead.error ?? 'unknown');
      const liveDecisions = liveRead.rows.filter(row => typeof row.meta?.roundDecisionTick === 'string');
      const livePrs = [...new Set(liveDecisions.map(row => row.meta?.pr))].sort();
      if (JSON.stringify(livePrs) !== JSON.stringify([7003, 7004, 7005])
        || liveDecisions.some(row => !['prove', 'split', 'delegate'].includes(String(row.meta?.roundDecision)))) {
        return fail('live-door-missing-decisions', `expected decisions for 7003, 7004, 7005; got ${JSON.stringify(liveDecisions)}`);
      }
      const liveKpi = readReviewRoundStats(projectReviewLedger(liveRead.rows));
      if (JSON.stringify(liveKpi) !== JSON.stringify({ prs: 5, p50: 4, p90: 6, max: 6, over3Prs: [7003, 7004, 7005] })) {
        return fail('live-door-kpi-mismatch', JSON.stringify(liveKpi));
      }
      const first = runReviewLoopTick(root, NOW, { tickId: TICK });
      if (!first.ok) return fail('live-review-loop-tick-failed', first.error);
      const expectedKpi = { prs: 5, p50: 4, p90: 6, max: 6, over3Prs: [7003, 7004, 7005] };
      if (JSON.stringify(first.kpi) !== JSON.stringify(expectedKpi)) {
        return fail('c1-kpi-literal-mismatch', `expected ${JSON.stringify(expectedKpi)}, got ${JSON.stringify(first.kpi)}`);
      }
      if (first.decisions.length !== 3 || first.decisions.some(d => !['prove', 'split', 'delegate'].includes(d.decision) || d.deduped)) {
        return fail('c1-same-tick-decision-missing', `expected three fresh prove/split/delegate decisions, got ${JSON.stringify(first.decisions)}`);
      }
      const afterFirst = io.store.read();
      if (!afterFirst.ok) return fail('ledger-read-after-tick-failed', afterFirst.error ?? 'unknown');
      const decisionRows = afterFirst.rows.filter(row => row.meta?.roundDecisionTick === TICK);
      if (decisionRows.length !== 3 || decisionRows.some(row => !['prove', 'split', 'delegate'].includes(String(row.meta?.roundDecision)))) {
        return fail('c1-decision-rows-not-recorded', `expected three ${TICK} decision rows, got ${JSON.stringify(decisionRows)}`);
      }
      const second = runReviewLoopTick(root, NOW, { tickId: TICK });
      const afterSecond = io.store.read();
      if (!second.ok || !afterSecond.ok || second.decisions.length !== 3 || second.decisions.some(d => !d.deduped)
        || afterSecond.rows.length !== afterFirst.rows.length) {
        return fail('same-tick-retry-not-idempotent', JSON.stringify({ second, firstRows: afterFirst.rows.length, secondRows: afterSecond.ok ? afterSecond.rows.length : null }));
      }
      const projected = projectReviewLedger(afterSecond.rows);
      const measured = readReviewRoundStats(projected);
      if (JSON.stringify(measured) !== JSON.stringify(expectedKpi)) {
        return fail('kpi-changed-after-decision-row', `expected ${JSON.stringify(expectedKpi)}, got ${JSON.stringify(measured)}`);
      }
      ctx.recorder.event('promise-kept.review-rounds', {
        kpi: first.kpi,
        decisions: first.decisions.map(d => ({ pr: d.pr, decision: d.decision })),
        sameTickRetryDeduped: second.decisions.every(d => d.deduped),
      });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
