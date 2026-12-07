import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchTrainReview } from '../../land-graph/train/review-dispatch.js';
import { loadCard } from '../../loop-agent/card.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../loop-agent/v3/review-loop-kind.js';
import { loadReviewStagePolicy, memoryReviewLedgerStore, projectReviewLedger } from '../stage-ledger/review.js';
import { trainRequestWaits } from './index.js';

const now = new Date('2026-12-07T01:55:00Z');
const head = 'abcdef012345abcdef012345abcdef012345abcd';
const oldest = 43000; // 출처: #43687 REVIEW-P0-FIRST replay, synthetic IDs for the older land waits
const p0 = 43636; // 출처: #43687 repair PR #43636 in the HQ lane
const firstAsk = 43675; // 출처: #43687 REVIEW-P0-FIRST replay, 01:37Z
const secondAsk = 43684; // 출처: #43687 REVIEW-P0-FIRST replay, 01:51Z
const landRow = (pr: number, at: string) => ({ pr, head, at, event: 'decision', cls: 'review-required' });
const rows = [
  // 출처: #43687 REVIEW-P0-FIRST replay, 100 older waits from the land graph
  ...Array.from({ length: 100 }, (_, i) => landRow(oldest + i, '2026-12-06T13:00:00Z')),
  landRow(p0, '2026-12-07T00:21:00Z'),
];

async function firstTick(queue: Set<number> | null, priorities = true) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-p0-first-'));
  try {
    const card = loadCard('review-loop');
    const store = memoryReviewLedgerStore();
    const io = { store, policy: loadReviewStagePolicy().policy!, pidAlive: () => false };
    dispatchTrainReview(io, secondAsk, head, new Date('2026-12-07T01:51:00Z'));
    dispatchTrainReview(io, firstAsk, head, new Date('2026-12-07T01:37:00Z'));
    const projection = projectReviewLedger(store.rows);
    const deps: ReviewLoopDeps = {
      landRows: () => rows,
      landQueueP0: () => queue,
      trainRequests: (nowMs, maxAgeMin) => trainRequestWaits(projection, nowMs, maxAgeMin),
      decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }), // 출처: #43687 synthetic single reviewer
      freeSlots: () => 4, // 출처: #43687 REVIEW-P0-FIRST replay, room for four reviews
      result: () => null,
      alive: () => false,
      logTail: () => '',
      start: () => { throw new Error('first tick sim only observes and plans'); },
      release: () => {},
      heartbeat: () => {},
      stop: () => false,
      writeTriage: () => false,
      post: () => null,
    };
    const body = createReviewLoopBody({ stateRoot, card }, deps);
    const policies = priorities ? card.policies : {
      ...card.policies,
      priority_p0_first: 0, // 출처: #43687 disabled YAML policy
      priority_train_asks_first: 0, // 출처: #43687 disabled YAML policy
    };
    return await withPolicies(policies, async () => {
      const ctx = { now, card } as BodyCtx;
      const obs = await body.observe(ctx) as Observation;
      return body.plan(obs, ctx).filter(step => step.action === 'review')
        .map(step => Number(step.target?.split('@')[0])); // 출처: #43687 the PR is the first field of a review target
    });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

test('12-07 10:5x: four slots serve P0, then train asks oldest first, then the oldest plain wait', async () => {
  expect(await firstTick(new Set([p0]))).toEqual([p0, firstAsk, secondAsk, oldest]);
});

test('an unreadable queue or both policies off preserves the old first tick', async () => {
  const oldOrder = [43000, 43001, 43002, 43003]; // 출처: #43687 REVIEW-P0-FIRST replay, the first four synthetic older waits
  expect(await firstTick(null)).toEqual(oldOrder);
  expect(await firstTick(new Set([p0]), false)).toEqual(oldOrder);
});
