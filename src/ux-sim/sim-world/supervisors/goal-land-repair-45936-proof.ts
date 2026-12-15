import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45936-PROOF',
  title: 'The repaired supply-refill head clears review and boards with its own receipt',
  async run(ctx) {
    const oldHead = '1'.repeat(40);
    const head = '2'.repeat(40);
    const main = '3'.repeat(40);
    const files = ['src/kit/supply-refill/index.ts'];
    const car: Car = { pr: 45936, head, files, changedLines: 20, priorRefusals: 0, receipt: 'green-repaired-head' };
    const reviewPolicy = loadReviewHoldPolicy();
    const facts: ReviewHoldFacts = {
      pr: car.pr, head, files, title: 'Repair supply refill', labels: [], waivers: [], landHold: null,
      now: Date.parse('2026-12-13T02:00:00Z'), pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
      reviews: [{ head: oldHead, verdict: 'fail', reviewer: 'sim-reviewer', at: '2026-12-13T00:00:00Z' }],
      carries: () => ({ same: false, unmeasured: false, reason: 'different patch' }),
    };
    assert.equal(reviewAdmission(facts, reviewPolicy).admit, false);
    const cleared = reviewAdmission({ ...facts,
      reviews: [...facts.reviews, { head, verdict: 'pass', reviewer: 'sim-reviewer', at: '2026-12-13T01:00:00Z' }],
    }, reviewPolicy);
    assert.equal(cleared.admit, true);

    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const landed: string[] = [];
    const ports: TrainPorts = {
      main: async () => main,
      build: async (_base, cars) => ({ commit: '4'.repeat(40), merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'synthetic green' }),
      land: async (_car, receipt) => {
        landed.push(receipt.prs['45936']!);
        return { landed: true, detail: 'synthetic land' };
      },
      now: () => facts.now ?? Date.parse('2026-12-13T02:00:00Z'),
      ledger: e => ctx.recorder.event('land-train', e),
    };
    // The receipt reader is a simulated boundary. Exercise how the train handles its decisions.
    const staleReceipt = await runLandTrain([car], { ...ports,
      verifyReceipt: async () => ({ why: 'receipt belongs to the previous head' }),
    }, policy, { root: join(ctx.universeRoot, 'stale') });
    assert.equal(staleReceipt.landed.length, 0);
    const conflict = await runLandTrain([car], { ...ports,
      build: async () => ({ commit: null, merged: [], conflicts: [{ car, why: 'merge conflict', withMain: true }] }),
    }, policy, { root: join(ctx.universeRoot, 'conflict') });
    assert.equal(conflict.landed.length, 0);
    assert.deepEqual(landed, []);

    const repaired = await runLandTrain([car], { ...ports,
      verifyReceipt: async candidate => candidate.head === head && candidate.receipt === 'green-repaired-head'
        ? { reviewRequired: !cleared.admit, head, receipt: 'green-repaired-head' }
        : { why: 'no same-head receipt' },
    }, policy, { root: join(ctx.universeRoot, 'repaired') });
    assert.deepEqual(repaired.landed.map(row => row.pr), [45936]);
    assert.deepEqual(landed, ['2222222222222222222222222222222222222222']);
    return { ok: true };
  },
}];
