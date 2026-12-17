import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46321-PROOF',
  title: 'The landing tick accepts same-head green evidence for the decision lock repair',
  async run(ctx) {
    const head = 'b'.repeat(40);
    const oldHead = 'a'.repeat(40);
    const focusedFile = 'src/decisions/decision-ledger.test.ts';
    const pr: PrInfo = {
      number: 46321, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Verify decision lock bounds and snapshot retry', author: 'fixture', files: [focusedFile],
    };
    const receipt: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: [focusedFile],
    };
    const policy = loadReviewHoldPolicy();
    const failed = { head: oldHead, verdict: 'fail', reviewer: 'terra', must: 1, security: 0,
      proof: { findings: [{ class: 'core' as const, text: 'Snapshot retry is unproven', scene: 'decide-version-freshness-retry' }] }, at: '2026-12-16T00:00:00Z' };
    const passed = { head, verdict: 'pass', reviewer: 'terra', must: 0, security: 0, at: '2026-12-17T00:00:00Z' };
    const cases = [
      { name: 'unchanged diff', receipt, olderHead: null, fail: 0, action: 'refuse', cls: 'review-must-fix' },
      { name: 'missing', receipt: null, olderHead: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, olderHead: oldHead, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', receipt, olderHead: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'green', receipt, olderHead: null, fail: 0, action: 'land', cls: null },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-17T00:00:00Z'),
        stateRoot: ctx.universeRoot, mode: 'live', slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => row.receipt, olderReceiptHead: () => row.olderHead,
        reviewHold: current => reviewAdmission({
          pr: current.number, head: current.head, title: current.title, labels: [], files: [focusedFile],
          landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, waivers: [],
          reviews: row.name === 'unchanged diff' ? [failed] : [failed, passed],
          carries: () => row.name === 'unchanged diff'
            ? { same: true, via: 'patch-id', patchId: 'c'.repeat(40) }
            : { same: false, unmeasured: false, reason: 'PR-owned diff changed' },
        }, policy),
        focused: () => ({ pass: 1, fail: row.fail }), security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions.find(candidate => candidate.pr === 46321);
      const observed = { name: row.name, action: decision?.action, cls: decision?.cls ?? null };
      ctx.recorder.event('land.repair.admission', observed);
      if (observed.action !== row.action || observed.cls !== row.cls) {
        return { ok: false, reason: 'Unexpected landing decision for the receipt', diff: JSON.stringify(observed) };
      }
    }
    return { ok: true };
  },
}];
