import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45924-PROOF',
  title: 'Market data repair enters the train on its reviewed head',
  async run(ctx) {
    const pr = 45924;
    const original = '42c7857a79ee764a9af6068dc8c8364292e4613c';
    const repaired = '9f5d6c2b123494feab2ad38b6671740798664fa0';
    const now = Date.parse('2026-12-13T00:00:00Z');
    const facts: ReviewHoldFacts = {
      pr, head: repaired, title: 'Market data adapter contract', labels: [],
      files: ['src/domains/market-data.ts'], landHold: null, now,
      pregateSecurity: { status: 'PASS', candidates: 0 },
      reviews: [{ head: original, verdict: 'fail', reviewer: 'fixture', at: new Date(now).toISOString() }],
      waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'different patch' }),
    };
    const policy = loadReviewHoldPolicy();
    // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the red review carries its finding (an open core) — a FAIL with no countable finding is read again
    // (review-required) instead, which is not what this scene is about.
    const redReview = reviewAdmission({
      ...facts, reviews: [{ head: repaired, verdict: 'fail', reviewer: 'fixture', at: new Date(now).toISOString(), must: 1,
        proof: { findings: [{ text: 'the adapter contract drops a market field', class: 'core' }] } }],
    }, policy);
    const greenReview = reviewAdmission({
      ...facts, reviews: [...facts.reviews, { head: repaired, verdict: 'pass', reviewer: 'fixture', at: new Date(now).toISOString() }],
    }, policy);
    const dir = join(ctx.universeRoot, 'GREEN');
    const queue = fileQueueStore(join(ctx.universeRoot, 'train.queue'));
    const current = { head: repaired, state: 'OPEN', draft: false, roundCap: false };
    const intake = createGreenIntake({
      dir, queue, ledger: row => ctx.recorder.event('train.intake', row),
      ledgerFile: join(ctx.universeRoot, 'train.jsonl'), now: () => now,
      readCurrent: () => current, facts: async () => new Map([[pr, current]]),
    }, { cap: 2, tickMs: 1_000, windowMs: 60_000 });
    writePregateReceipt(join(dir, '45924-42c7857a79ee-fixture'), {
      pr, head: original, status: 'LIGHT_PASS_NOT_FULL_GATE',
    });
    utimesSync(join(dir, '45924-42c7857a79ee-fixture', 'receipt.json'), now / 1000, now / 1000);
    await intake.sweep();
    const queuedWithOldReceipt = queue.snapshot();
    writePregateReceipt(join(dir, '45924-9f5d6c2b1234-fixture'), {
      pr, head: repaired, status: 'LIGHT_PASS_NOT_FULL_GATE',
    });
    utimesSync(join(dir, '45924-9f5d6c2b1234-fixture', 'receipt.json'), now / 1000, now / 1000);
    await intake.sweep();
    const queuedWithNewReceipt = queue.snapshot();
    if (redReview.admit || redReview.cls !== 'review-fail' || !greenReview.admit || greenReview.via !== 'clear'
      || queuedWithOldReceipt !== ''
      // FRESH-GREEN-FIRST (#54565): the queue line also says when the head turned green.
      || queuedWithNewReceipt !== '45924|p1 green-intake head=9f5d6c2b1234 receipt=45924-9f5d6c2b1234-fixture green=2026-12-13T00:00Z\n') {
      return { ok: false, reason: 'Unexpected review or train admission',
        diff: JSON.stringify({ redReview, greenReview, queuedWithOldReceipt, queuedWithNewReceipt }) };
    }
    return { ok: true };
  },
}];
