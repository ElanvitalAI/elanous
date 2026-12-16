import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46005-PROOF',
  title: 'The certificate-error repair needs a clearing review and a green receipt for its head',
  async run(ctx) {
    const oldHead = '94f5c6f2fedce22e6d5d3ca2736a360ccc17410c';
    const head = 'b'.repeat(40);
    const pr = { number: 46005, head, title: 'Stop desktop agents on certificate errors', base: 'main',
      state: 'OPEN', draft: false, author: 'fixture', files: ['apps/desktop/src/browser-pane.ts'] } satisfies Facts['pr'];
    const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['apps/desktop/src/browser-pane-handoff.test.ts'] };
    const failed: ReviewRecord = { head: oldHead, verdict: 'fail', at: '2026-12-13T06:00:00Z',
      reviewer: 'fixture', must: 1, security: 0 };
    const passed: ReviewRecord = { head, verdict: 'pass', at: '2026-12-13T07:00:00Z',
      reviewer: 'fixture', must: 0, security: 0 };
    const policy = loadReviewHoldPolicy();
    const admission = (reviews: ReviewRecord[]) => reviewAdmission({
      pr: pr.number, head, title: pr.title, labels: [], files: pr.files, pregateSecurity: null,
      landHold: null, reviews, waivers: [], now: Date.parse('2026-12-13T08:00:00Z'),
      carries: () => ({ same: false, unmeasured: false, reason: 'The repair changes the PR diff' }),
    }, policy);
    const facts: Facts = { pr, receipt, olderReceiptHead: null, focused: { pass: 10, fail: 0 },
      hold: null, security: [], landedBefore: false, reviewHold: admission([failed, passed]) };
    const green = decide(facts);
    const stale = decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead });
    const red = decide({ ...facts, focused: { pass: 9, fail: 1 } });
    const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } });
    const unreviewed = decide({ ...facts, reviewHold: admission([failed]) });
    const outcomes = { green: green.action, stale: stale.cls, red: red.cls, conflict: conflict.cls, unreviewed: unreviewed.cls };
    ctx.recorder.event('land.repair.admission', outcomes);
    return green.action === 'land' && stale.cls === 'stale-head' && red.cls === 'baseline-failing-focused'
      && conflict.cls === 'merge-conflict' && unreviewed.cls === 'review-required'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
