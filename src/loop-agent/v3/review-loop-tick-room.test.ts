// REVIEW-TICK-USES-ITS-ROOM — the live deps read a real snapshot and real receipts; only the reviewer choice and the process start are fake.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../kit/receipt/index.js';
import { writeRoster } from '../../kit/work-pull/index.js';
import { loadCard } from '../card.js';
import type { BodyCtx, Observation } from '../runtime.js';
import { withPolicies } from '../policy-context.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from './review-loop-kind.js';

async function reviewsPlanned(o: { snapshotAgeMin: number; maxPerTick: number; omitPolicies?: boolean }): Promise<number> {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-tick-room-'));
  try {
    const now = new Date('2026-12-23T00:00:00Z');
    const loaded = loadCard('review-loop');
    const card = o.omitPolicies ? { ...loaded, policies: undefined } : loaded;
    const greenDir = join(stateRoot, 'green');
    const live = liveReviewLoopDeps({ stateRoot, card }, { greenDir, resolveRepo: () => ({ root: stateRoot, slug: null }) });
    const prs = Array.from({ length: 30 }, (_, i) => {
      const number = i + 1, head = number.toString(16).padStart(4, '0').padEnd(40, '0');
      writePregateReceipt(join(greenDir, `${number}-${head.slice(0, 12)}-sim`), { pr: number, head, status: 'GATES_PASS_REVIEW_REQUIRED' });
      return { number, headRefOid: head, isDraft: false, state: 'OPEN', body: `칸: GREEN-CELL-${number}`, files: [] };
    });
    const file = snapshotPath(stateRoot, { slug: null });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: now.getTime() - o.snapshotAgeMin * 60_000, prs }));
    writeRoster(stateRoot, { version: '0.4.25', cells: ['GREEN-CELL-1'], by: 'OP', nowMs: now.getTime() });
    const deps: ReviewLoopDeps = {
      landRows: () => [], proactiveGreenWaits: live.proactiveGreenWaits,
      decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      freeSlots: () => 20, result: () => null, alive: () => true, logTail: () => '', start: pr => ({ ok: true, token: String(pr), pid: pr }),
      release() {}, heartbeat() {}, stop: () => true, writeTriage: () => false, post: () => null,
    };
    const body = createReviewLoopBody({ stateRoot, card }, deps);
    return await withPolicies({ ...loaded.policies, max_per_tick: o.maxPerTick }, async () => {
      const ctx = { now, card } as BodyCtx;
      return body.plan(await body.observe(ctx) as Observation, ctx).filter(a => a.action === 'review').length;
    });
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}

test('a PR list a few minutes old still feeds the queue, and one past the stale limit does not', async () => {
  expect(await reviewsPlanned({ snapshotAgeMin: 5, maxPerTick: 8 })).toBe(8);
  expect(await reviewsPlanned({ snapshotAgeMin: 16, maxPerTick: 8 })).toBe(0);
});

test('the phase number for one tick is the number of starts, inside the agent range', async () => {
  expect(await reviewsPlanned({ snapshotAgeMin: 0, maxPerTick: 12 })).toBe(12);
  expect(await reviewsPlanned({ snapshotAgeMin: 0, maxPerTick: 40 })).toBe(16);
});

test('a card without policies still queues GREEN heads', async () => {
  expect(await reviewsPlanned({ snapshotAgeMin: 0, maxPerTick: 8, omitPolicies: true })).toBe(8);
});
