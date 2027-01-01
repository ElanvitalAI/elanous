import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { join } from 'node:path';
import { runTick } from '../../../judge-butler/body.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';
import { judgeWorld } from './dsp-tick-budget-resume.js';
import { proveElasticCaps } from './JUDGE-DOORS-ELASTIC-CAPS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58891-PROOF',
  title: 'Judge door scene and main reporting survive the merge and reviewed head reaches landing',
  async run(ctx) {
    // Run the original scene, including its assertions and real external-door seams.
    const caps = await proveElasticCaps(join(ctx.universeRoot, 'caps'));
    equal(caps.signed, 30);

    const world = judgeWorld({ cells: 0, root: join(ctx.universeRoot, 'report') });
    try {
      world.ports.signRoadTimings = () => ({ git: { count: 2, seconds: 3 } });
      const report = await runTick({ now: new Date(world.now()), version: '0.4.8', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [], signDeadlineMs: null }, world.ports, { measureWaits: true });
      equal(report.signBudget?.cap, 6);
      deepStrictEqual(report.waits?.git, { count: 2, seconds: 3 });
      deepStrictEqual(report.waits?.longestBlocked, { count: 1, seconds: 0 });
      deepStrictEqual(report.signRound, { signed: 0, refused: 0, carried: 0 });
      ok(report.budget?.phases);
    } finally { world.dispose(); }

    // The receipt and reviews represent external facts, not an actual CI or review result.
    const head = 'b'.repeat(40);
    const oldHead = 'a'.repeat(40);
    const pr: PrInfo = { number: 58891, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair judge doors', author: 'fixture', files: ['src/judge-butler/body.ts'] };
    const reviews: ReviewRecord[] = [{ head, verdict: 'fail', reviewer: 'fixture', at: '2026-12-27T00:00:00Z', security: 0, must: 1,
      proof: { findings: [{ class: 'core', text: 'Must fix before landing' }] } }];
    let receiptHead = oldHead;
    let calls = 0;
    const deps: LandDeps = {
      now: () => new Date('2026-12-27T01:00:00Z'), stateRoot: join(ctx.universeRoot, 'land'), mode: 'live', synthetic: true, slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, wanted) => number === 58891 && wanted === receiptHead ? { head: receiptHead, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/ux-sim/sim-world/supervisors/JUDGE-DOORS-ELASTIC-CAPS.sim.test.ts'] } : null,
      olderReceiptHead: () => receiptHead,
      reviewHold: (target, receipt) => reviewAdmission({ pr: target.number, head: target.head, title: target.title, files: target.files, labels: [], landHold: null,
        pregateSecurity: receipt ? { status: 'REVIEW_REQUIRED', candidates: 1 } : null, reviews, waivers: [], now: Date.parse('2026-12-27T01:00:00Z'),
        carries: () => ({ same: false, unmeasured: false, reason: 'different changes' }) }, loadReviewHoldPolicy()),
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async (target, receipt) => { equal(target.head, head); equal(receipt.head, head); calls++; return { rc: 0, text: 'synthetic merge' }; },
      post: () => {}, record: () => {},
    };
    equal((await tickLand(deps)).decisions[0]?.cls, 'stale-head');
    receiptHead = head;
    equal((await tickLand(deps)).decisions[0]?.cls, 'review-must-fix');
    reviews.splice(0); // A separate history models a head whose review is non-failing.
    reviews.push({ head, verdict: 'pass', reviewer: 'fixture', at: '2026-12-27T00:30:00Z', security: 0 });
    const ready = await tickLand(deps);
    equal(ready.decisions[0]?.action, 'land');
    equal(ready.decisions[0]?.head, head);
    equal(calls, 1);
    ctx.recorder.event('land-repair.58891', { signed: caps.signed, reviewed: true, calls });
    return { ok: true };
  },
}];
