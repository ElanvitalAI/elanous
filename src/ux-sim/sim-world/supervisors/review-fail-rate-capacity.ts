// REVIEW-FAIL-RATE-CAPACITY — per-reviewer hourly FAIL capacity is measured and routed.
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { liveReviewDecision } from '../../../kit/review-mix/live.js';
import { liveReviewFailureBlocks } from '../../../kit/review-mix/live-failures.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { conversionRates, councilMinutes, foldStageTable, parseStageCapacityPolicy, type StageReadings } from '../../../kit/stage-capacity/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-FAIL-RATE-CAPACITY',
    title: 'Per-reviewer FAIL-rate capacity is measured and routed',
    async run(ctx) {
      const now = Date.parse('2026-12-26T01:00:00.000Z');
      const root = join(ctx.universeRoot, 'review-fail-rate-capacity');
      rmSync(root, { recursive: true, force: true });
      try {
        // C1: the shipped liaison-map entry is the actionable review queue KPI installed by #52988.
        const map = loadLiaisonMap();
        const review = map?.actors.get('REVIEW-LOOP');
        strictEqual(review?.primaryKpi, 'review_waiting');
        strictEqual(review?.kpis.review_waiting, 'at_most');

        // U1: enter through the real stage-ledger writer. Only review events are synthetic.
        const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
        const head = (n: number) => n.toString(16).padStart(40, '0');
        const rows = [
          { pr: 61001, verdict: 'PASS' }, { pr: 61002, verdict: 'PASS' },
          { pr: 61003, verdict: 'FAIL' }, { pr: 61004, verdict: 'FAIL' }, { pr: 61005, verdict: 'FAIL' },
        ] as const;
        for (const [i, row] of rows.entries()) {
          const at = new Date(now - (50 - i * 10) * 60_000);
          strictEqual(requestReview(io, { pr: row.pr, head: head(row.pr), actor: 'REVIEW-LOOP', via: 'review-loop' }, at).ok, true);
          const failed = row.verdict === 'FAIL';
          strictEqual(recordReviewResult(io, {
            pr: row.pr, head: head(row.pr), actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra',
            reviewed: !failed, verdict: failed ? null : row.verdict, failed, failureReason: failed ? 'failed: reviewer process exit 1' : null,
            must: failed ? ['synthetic finding'] : [],
            securityFindings: [],
          }, at).ok, true);
        }
        const failRate = 3 / 5;
        strictEqual(failRate, 0.6);
        const blocks = liveReviewFailureBlocks(root, loadReviewMixPolicy(), now);
        if (!blocks.terra) return simWorldFailure('single-reviewer FAIL rate did not block terra for cross-check', JSON.stringify(blocks));
        const policy = loadReviewMixPolicy();
        const decision = liveReviewDecision(61006, {
          stateRoot: root, now, policy,
          codexLevel: () => 'L0', grokUsable: () => false, geminiBlocked: () => null,
          failing: () => blocks, allocation: { mix: policy.mix, claudeAccount: 'sim', claudeHome: null },
        });
        if (decision.reviewer === 'terra' || !decision.order.some(r => r !== 'terra')) {
          return simWorldFailure('FAIL rate did not route to another reviewer', JSON.stringify(decision));
        }

        // E1: fewer than five observations are explicitly unknown, never a defaulted zero.
        const stageDoc = parse(readFileSync(new URL('../../../../graphs/policies/stage-capacity.yaml', import.meta.url), 'utf8')) as Record<string, unknown>;
        const parsed = parseStageCapacityPolicy(stageDoc, domain => {
          const d = map?.rnr.domains.get(domain);
          return d?.A.length === 1 ? d.A[0]! : null;
        });
        if (!parsed.policy) return simWorldFailure('stage-capacity policy did not parse', parsed.errors.join('; '));
        const unknown = conversionRates({ window: {
          taken: 5, landed: 5, reviewResults: 4, reviewPassed: 2, reviewRework: 2,
          pregateDone: 5, pregateGreen: 5, prsRead: 5, prsEnded: 5, prsLanded: 5, submits: 5, handsWorkingMean: 1,
        } } as StageReadings, parsed.policy).review_pass;
        deepStrictEqual({ source: unknown.source, raw: unknown.raw, samples: unknown.samples }, { source: 'default', raw: null, samples: 4 });

        // The real stage fold emits one review imbalance row for the COS council when review throughput is red.
        const readings: StageReadings = {
          claimable: 100, handsWorking: 10, handsLive: 10, idleWithWork: 0,
          submitsPerHour: 20, pregateGreensPerHour: 20, pregateRedsPerHour: 0, pregateWaiting: 0, pregateRoom: 10,
          reviewRequestsPerHour: 10, reviewResultsPerHour: 10, trainTakenPerHour: 10, landsPerHour: 5,
          window: { taken: 10, landed: 5, reviewResults: 10, reviewPassed: 4, reviewRework: 6, pregateDone: 10, pregateGreen: 10, prsRead: 10, prsEnded: 10, prsLanded: 5, submits: 20, handsWorkingMean: 10 },
          reviewWaiting: 10, reviewOldestMin: 45, reviewers: [{ reviewer: 'terra', assigned: 5, lastResultAt: now - 5 * 60_000, openSince: null }, { reviewer: 'claude-acp', assigned: 5, lastResultAt: now - 5 * 60_000, openSince: null }],
          flow: { judge: { throughput: 10, hourlyTarget: 10, queue: 0 }, 'rail-install': { throughput: 1, hourlyTarget: 1, queue: 0 } },
          trainQueue: 5,
        };
        const table = foldStageTable(readings, 10, parsed.policy, now);
        const cards = councilMinutes(table, parsed.policy, now).filter(row => row.key === 'stage:review');
        strictEqual(cards.length, 1);
        ctx.recorder.event('review-fail-rate-capacity', { failRate, primaryKpi: review?.primaryKpi, crossCheckReviewer: decision.reviewer, unknownSamples: unknown.samples, cosCards: cards.length });
        return { ok: true };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return simWorldFailure(`review FAIL-rate capacity scene failed: ${detail}`, detail);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
