import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import { droppedHeadOf, parseQueueDrops } from '../../../land-graph/train/queue-drop.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as keyIssuerScenarios } from './LLM-KEY-ISSUER-CHECK-ALL-PROVIDERS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56517-PROOF',
  title: 'PR #56517 keeps LLM-KEY-ISSUER-CHECK-ALL-PROVIDERS green, clears dropped old head, pins red/stale heads, and lands on a same-head green receipt',
  async run(ctx) {
    const scenarioResult = await keyIssuerScenarios[0]!.run(ctx);
    if (!scenarioResult.ok) return scenarioResult;

    const oldHead = '37cc63428a88ce325200cb06463cd2d82076b508';
    const repairedHead = 'a'.repeat(40);
    const drops = parseQueueDrops(
      `${JSON.stringify({ pr: 56517, head: oldHead, by: 'TRAIN-MANAGER', why: 'dropped', at: '2026-12-25T06:52:25.570Z' })}\n`,
      { seatState: join(ctx.universeRoot, 'seat-state') },
    );
    if (!droppedHeadOf(drops, 56517, oldHead)) {
      return simWorldFailure('oldHead not marked dropped', 'Expected old head 37cc63428a88 to be marked dropped');
    }
    if (droppedHeadOf(drops, 56517, repairedHead)) {
      return simWorldFailure('repairedHead still marked dropped', 'Expected repaired head to clear the prior head drop');
    }

    let pr: PrInfo = {
      number: 56517,
      head: oldHead,
      base: 'main',
      state: 'OPEN',
      draft: false,
      title: 'fix(ux-sim): verify foreign keys are never exposed in yielded provider responses (SCENES-LOOK-AT-THE-CORE-17)',
      author: 'fixture',
      files: ['src/ux-sim/sim-world/supervisors/LLM-KEY-ISSUER-CHECK-ALL-PROVIDERS.ts'],
    };
    let receiptHead = oldHead;
    let receiptRed = true;
    const policy = loadReviewHoldPolicy();
    const reviews: ReviewRecord[] = [{
      head: oldHead,
      verdict: 'fail',
      reviewer: 'terra',
      at: '2026-12-25T06:50:00Z',
      security: 0,
      must: 1,
      proof: { findings: [{ class: 'core', text: 'Needs merge with origin/main and fresh head.' }] },
    }];
    const stateRoot = join(ctx.universeRoot, 'land-state');
    mkdirSync(stateRoot, { recursive: true });
    const deps: LandDeps = {
      now: () => new Date('2026-12-25T07:00:00Z'),
      stateRoot,
      mode: 'shadow',
      slots: 1,
      listPrs: async () => [pr],
      prNow: async () => pr,
      receipt: (number, head) => number === 56517 && head === receiptHead ? {
        head,
        dir: ctx.universeRoot,
        rawDir: ctx.universeRoot,
        host: 'fixture',
        focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56517-PROOF.test.ts'],
        ...(receiptRed ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, head) => number === 56517 && head !== receiptHead ? receiptHead : null,
      reviewHold: (target, receipt) => reviewAdmission({
        pr: target.number,
        head: target.head,
        title: target.title,
        files: target.files,
        labels: [],
        landHold: null,
        pregateSecurity: receipt ? { status: 'REVIEW_REQUIRED', candidates: 1 } : null,
        reviews,
        waivers: [],
        now: Date.parse('2026-12-25T07:00:00Z'),
        carries: () => ({ same: false, unmeasured: false, reason: 'different changes' }),
      }, policy),
      focused: () => ({ pass: 1, fail: 0 }),
      security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); },
      post: () => {},
      record: () => {},
      decideBudgetSec: 180,
      orderPriority: /\bp0\b/u,
    };

    const redOld = (await tickLand(deps)).decisions[0];
    pr = { ...pr, head: repairedHead };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = repairedHead;
    receiptRed = true;
    const redNew = (await tickLand(deps)).decisions[0];
    receiptRed = false;
    const unreviewed = (await tickLand(deps)).decisions[0];
    reviews.push({ head: repairedHead, verdict: 'pass', reviewer: 'terra', at: '2026-12-25T07:01:00Z', security: 0 });
    const ready = (await tickLand(deps)).decisions[0];

    const actual = [redOld?.cls, stale?.cls, redNew?.cls, unreviewed?.cls, ready?.action, ready?.cls, ready?.head];
    ctx.recorder.event('land.repair.56517.proof', { actual });
    return redOld?.cls === 'pregate-red'
      && stale?.cls === 'stale-head'
      && redNew?.cls === 'pregate-red'
      && unreviewed?.cls === 'review-required'
      && ready?.action === 'land'
      && ready.head === repairedHead
      ? { ok: true }
      : simWorldFailure(JSON.stringify(actual), 'PR #56517 repair proof failed admission checks');
  },
}];
