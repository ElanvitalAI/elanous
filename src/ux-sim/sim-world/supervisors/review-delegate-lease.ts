// REVIEW-DELEGATE-LEASE-1 — reproduce baseline RED under 50 completed reviews and HQ tick starvation.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewDecision } from '../../../kit/review-mix/index.js';
import { readReviewLoopState, triageReview, type ReviewResultView } from '../../../kit/review-loop/index.js';
import {
  loadReviewStagePolicy,
  memoryReviewLedgerStore,
  projectReviewLedger,
  requestReview,
} from '../../../kit/stage-ledger/review.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { loadCard } from '../../../loop-agent/card.js';
import type { SimWorldScenario } from '../types.js';

export interface DelegatedReviewInput {
  readonly pr: number;
  readonly head: string;
  readonly kind: 'over-strict' | 'security4-fail' | 'missing-reason';
  readonly view: ReviewResultView;
}

export function buildStarved50Reviews(seed: number): DelegatedReviewInput[] {
  const reviews: DelegatedReviewInput[] = [];
  for (let i = 0; i < 50; i++) {
    const pr = 45000 + seed * 100 + i;
    const head = `${seed.toString(16)}${i.toString(16).padStart(2, '0')}`.padEnd(40, 'a');
    if (i < 35) {
      reviews.push({
        pr,
        head,
        kind: 'over-strict',
        view: { verdict: 'FAIL', reviewer: 'codex', security: [], mustFix: [`Over-strict formatting hint #${pr}`], shouldFix: [] },
      });
    } else if (i < 45) {
      reviews.push({
        pr,
        head,
        kind: 'security4-fail',
        view: { verdict: 'FAIL', reviewer: 'terra', security: [`Unauthenticated write on route ${pr}`], mustFix: [], shouldFix: [] },
      });
    } else {
      reviews.push({
        pr,
        head,
        kind: 'missing-reason',
        view: { verdict: 'FAIL', reviewer: 'codex', security: [], mustFix: [], shouldFix: [] },
      });
    }
  }
  return reviews;
}

export interface StarvedBaselineMetrics {
  readonly totalReviews: number;
  readonly hqTicks: number;
  readonly triagedLocallyByDelegate: number;
  readonly delegatedEnvelopesRecorded: number;
  readonly settledInLedgerUnderStarvation: number;
  readonly missingReasonRefusals: number;
  readonly security4Delegated: number;
}

export function runStarvedReviewBaseline(stateRoot: string, seed: number): StarvedBaselineMetrics {
  const home = join(stateRoot, 'loop-agents', 'review-loop');
  mkdirSync(home, { recursive: true });
  const reviews = buildStarved50Reviews(seed);

  const store = memoryReviewLedgerStore();
  const policy = loadReviewStagePolicy().policy!;
  const io = { store, policy };
  const now = new Date('2026-12-09T18:30:00Z');
  for (const r of reviews) {
    requestReview(io, { pr: r.pr, head: r.head, actor: 'REVIEW-LOOP', via: 'review-loop', reason: 'land-graph review-required' }, now);
  }

  // Instantiate the real review-loop body (starved: 0 HQ observe/act ticks executed).
  const card = loadCard('review-loop');
  const decisionOf = (pr: number): ReviewDecision => ({
    pr,
    primary: 'codex',
    order: ['codex', 'terra'],
    fallback: ['grok'],
    blocked: {},
    mixKey: 'sim',
  } as unknown as ReviewDecision);
  createReviewLoopBody({ stateRoot, card }, {
    landRows: () => reviews.map((r) => ({ at: now.toISOString(), pr: r.pr, head: r.head, event: 'decision', cls: 'review-required' })),
    decide: decisionOf,
    freeSlots: () => 4,
    result: (pr, head) => reviews.find((r) => r.pr === pr && r.head === head)?.view ?? null,
    alive: () => false,
    logTail: () => '',
    start: () => ({ ok: false, why: 'hq-starved' }),
    release: () => {},
    heartbeat: () => {},
    stop: () => false,
    writeTriage: () => false,
    post: () => null,
  });

  // origin/main settles ONLY inside HQ review-loop ticks; under HQ tick starvation, 0 envelopes & 0 settled rows are emitted.
  const loopState = readReviewLoopState(home);
  const proj = projectReviewLedger(store.rows);
  const settledCount = proj.list.filter((e) => e.state === 'result' && e.reviewed).length;
  const envelopeCount = Object.keys(loopState.settled).length;
  // Note: without envelope-refused contract, triageReview treats missing-reason FAIL as plain 'clear' instead of refusing.
  const missingReasonRefusals = store.rows.filter((row) => (row as { event?: string }).event === 'envelope.refused: no-reason').length;

  // Verify real triageReview also exists on origin/main but is never invoked without HQ ticking.
  const sampleTriage = triageReview(reviews[0]!.view);
  void sampleTriage;

  return {
    totalReviews: reviews.length,
    hqTicks: 0,
    triagedLocallyByDelegate: 0,
    delegatedEnvelopesRecorded: envelopeCount,
    settledInLedgerUnderStarvation: settledCount,
    missingReasonRefusals,
    security4Delegated: 0,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-DELEGATE-LEASE',
    title: '리뷰 위임 판정의 RED 재현을 증명',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'state');
      mkdirSync(root, { recursive: true });
      const metrics = runStarvedReviewBaseline(root, ctx.seed);
      ctx.recorder.event('review-delegate-lease.baseline', { ...metrics });
      if (metrics.delegatedEnvelopesRecorded === 50 && metrics.settledInLedgerUnderStarvation === 50 && metrics.missingReasonRefusals === 5) {
        return { ok: true };
      }
      return {
        ok: false,
        reason: 'review-delegate-lease-missing',
        diff: `origin/main under HQ starvation settled ${metrics.settledInLedgerUnderStarvation}/50 reviews, delegatedEnvelopes=${metrics.delegatedEnvelopesRecorded}, noReasonRefusals=${metrics.missingReasonRefusals}`,
      };
    },
  },
];
