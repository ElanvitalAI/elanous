import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { loadReviewStagePolicy, memoryReviewLedgerStore, projectReviewLedger, recordReviewResult, reviewSubject, type ReviewIo } from '../../kit/stage-ledger/review.js';
import { parseLandTrainPolicy, type Car } from './plan.js';
import { pickTrain, type ServeDeps } from './queue.js';
import { dispatchTrainReview, reviewSettledOn } from './review-dispatch.js';

// 출처: #43641 — 12-07 08:3x replay with synthetic PR IDs, four REVIEW_REQUIRED receipts and two plain cars.
const NOW = new Date('2026-12-07T08:35:00+09:00');
const shipped = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
// The reorder scene measures the old race (review-required cars board while their review runs) — TRAIN-BOARD-REVIEW-GATE-FIRST
// (board-review-gate-first.sim.test.ts) covers the shipped gate, where only cleared cars board.
const policy = { ...shipped, intake: { ...shipped.intake, boardReviewClearedOnly: false } };
// 출처: #43641 — synthetic car IDs, with plain cars interleaved among security cars.
const cars = [
  { pr: 101, reviewRequired: true },
  { pr: 201 },
  { pr: 102, reviewRequired: true },
  { pr: 103, reviewRequired: true },
  { pr: 202 },
  { pr: 104, reviewRequired: true },
].map((car): Car => ({
  // 출처: #43641 — valid head length and low-risk cars for the boarding scene.
  ...car, head: car.pr.toString(16).padStart(40, 'a'), files: [`src/car-${car.pr}.ts`],
  changedLines: 1, priorRefusals: 0, receipt: `GREEN/${car.pr}`,
}));

function scene() {
  const store = memoryReviewLedgerStore();
  const io: ReviewIo = { store, policy: loadReviewStagePolicy().policy!, pidAlive: () => true };
  const events: Record<string, unknown>[] = [];
  let lines = cars.map(({ pr }) => ({ pr, note: '' }));
  const deps: ServeDeps = {
    queue: {
      read: () => lines,
      take: (prs) => { lines = lines.filter(({ pr }) => !prs.includes(pr)); },
      requeue: (rest) => { lines = [...rest, ...lines]; },
    },
    resolve: async (prs) => ({
      cars: cars.filter(({ pr }) => prs.includes(pr)).map((car) => {
        // An admitted car loses reviewRequired at live intake once its review clears.
        if (car.reviewRequired && settled(car.pr, car.head)) return { ...car, reviewRequired: false, reviewCleared: true };
        return car;
      }),
      skipped: [],
    }),
    // 출처: #43641 — convert the shipped backoff from seconds to milliseconds.
    reviewAskAhead: async (car, now) => dispatchTrainReview(io, car.pr, car.head, now,
      { refreshAfterMs: policy.intake.holdBackoffSec * 1000 }),
    reviewSettled: settled,
    now: () => NOW.getTime(),
    ledger: (event) => { events.push(event); },
    runTrain: async () => { throw new Error('pickTrain must not run a train'); },
    wait: async () => {},
  };
  function settled(pr: number, head: string) {
    return reviewSettledOn(projectReviewLedger(store.rows), pr, head);
  }
  return { deps, io, store, events };
}

describe('12-07 08:3x review ask ahead', () => {
  test('intake asks for every security PR@head even when none can board, and re-intake dedupes', async () => {
    const { deps, store, events } = scene();
    const busy = new Set(cars.flatMap((car) => car.files ?? []));
    expect(await pickTrain(deps, policy, busy, new Set())).toEqual([]);
    const security = cars.filter((car) => car.reviewRequired);
    const asks = () => events.filter(({ event }) => event === 'train.review-ask-ahead');
    expect(asks()).toEqual(security.map(({ pr, head }) => ({ event: 'train.review-ask-ahead', pr, head, state: 'asked' })));
    expect(store.rows).toHaveLength(security.length);
    expect([...projectReviewLedger(store.rows).entries.keys()]).toEqual(security.map(({ pr, head }) => reviewSubject(pr, head)));
    expect(await pickTrain(deps, policy, busy, new Set())).toEqual([]);
    expect(store.rows).toHaveLength(security.length);
    expect(asks().slice(security.length).map((event) => event.state)).toEqual(security.map(() => 'queued'));
  });

  test.each([true, false])('boarding preserves plain slots with reviewSettled port present=%s', async (withPort) => {
    const { deps, io } = scene();
    // 출처: #43641 — the third security car settles before boarding.
    const reviewed = cars.find(({ pr }) => pr === 103)!;
    expect(recordReviewResult(io, {
      pr: reviewed.pr, head: reviewed.head, actor: 'REVIEW-LOOP', via: 'review-loop',
      reviewer: 'terra', reviewed: true, verdict: 'PASS', disposition: 'clear',
      must: [], edge: [], rejected: [], securityFindings: [],
    }, NOW).ok).toBe(true);
    if (!withPort) delete deps.reviewSettled;
    const train = await pickTrain(deps, policy, new Set(), new Set());
    // 출처: #43641 — only the four security slots change order.
    expect(train.map(({ pr }) => pr)).toEqual(withPort
      ? [103, 201, 101, 102, 202, 104]
      : [101, 201, 102, 103, 202, 104]);
  });

  test('shipped gate: only the settled security car boards next to the plain cars · the rest wait for their review', async () => {
    const { deps, io } = scene();
    const reviewed = cars.find(({ pr }) => pr === 103)!;
    expect(recordReviewResult(io, {
      pr: reviewed.pr, head: reviewed.head, actor: 'REVIEW-LOOP', via: 'review-loop',
      reviewer: 'terra', reviewed: true, verdict: 'PASS', disposition: 'clear',
      must: [], edge: [], rejected: [], securityFindings: [],
    }, NOW).ok).toBe(true);
    const train = await pickTrain(deps, shipped, new Set(), new Set());
    expect(train.map(({ pr }) => pr)).toEqual([201, 103, 202]);
  });
});
