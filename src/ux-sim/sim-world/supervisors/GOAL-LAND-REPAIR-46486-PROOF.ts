import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46486-PROOF',
  title: 'The landing tick pins a red head and admits the repaired head with its own green receipt',
  async run(ctx) {
    const oldHead = '2260c5bc94fbc4ed8e9999bdf0bfeb5df4fb3933';
    const newHead = 'b'.repeat(40);
    let pr: PrInfo = {
      number: 46486, head: oldHead, base: 'main', state: 'OPEN', draft: false,
      title: 'Support remote first-run setup and OAuth paste-back', author: 'fixture', files: ['src/onboarding/web-first.ts'],
    };
    let receiptHead = oldHead;
    let receiptRed = false;
    const policy = loadReviewHoldPolicy();
    const reviews: ReviewRecord[] = [{
      head: oldHead, verdict: 'fail', reviewer: 'terra', at: '2026-12-14T23:00:00Z',
      security: 0, must: 1,
      proof: { findings: [{ class: 'core', text: 'The proof lacks a stale receipt case.' }] },
    }];
    const deps: LandDeps = {
      now: () => new Date('2026-12-15T00:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, head) => number === 46486 && head === receiptHead ? {
        head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/onboarding/web-first.test.ts'],
        ...(receiptRed ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, head) => number === 46486 && head !== receiptHead ? receiptHead : null,
      reviewHold: (target, receipt) => reviewAdmission({
        pr: target.number, head: target.head, title: target.title, files: target.files, labels: [],
        landHold: null, pregateSecurity: receipt ? { status: 'REVIEW_REQUIRED', candidates: 1 } : null,
        reviews, waivers: [], now: Date.parse('2026-12-15T00:00:00Z'),
        carries: () => ({ same: false, unmeasured: false, reason: 'different changes' }),
      }, policy),
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const blocked = (await tickLand(deps)).decisions[0];
    pr = { ...pr, head: newHead };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = newHead;
    receiptRed = true;
    const red = (await tickLand(deps)).decisions[0];
    receiptRed = false;
    const unreviewed = (await tickLand(deps)).decisions[0];
    reviews.push({ head: newHead, verdict: 'pass', reviewer: 'terra', at: '2026-12-15T00:00:00Z', security: 0 });
    const ready = (await tickLand(deps)).decisions[0];
    const actual = [blocked?.cls, stale?.cls, red?.cls, unreviewed?.cls, ready?.action, ready?.cls, ready?.why, ready?.head];
    ctx.recorder.event('land.repair.admission', { actual });
    return blocked?.cls === 'review-must-fix' && stale?.cls === 'stale-head'
      && red?.cls === 'pregate-red' && unreviewed?.cls === 'review-required'
      && ready?.action === 'land' && ready.head === newHead
      ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
