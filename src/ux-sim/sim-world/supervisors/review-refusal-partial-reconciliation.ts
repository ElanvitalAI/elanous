// Partial proof: a real review admission and land-refusal ledger reconcile within the owner clock.
// This does not prove that TRAIN-MANAGER schedules the review or that a real incident closed in time.
import { strict as assert } from 'node:assert';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { reconcileIncidents, type Refusal } from '../../../land-graph/refusal-incident.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-REFUSAL-PARTIAL-RECONCILIATION',
  title: 'A clearing review can close a land refusal before its clock',
  async run(ctx) {
    try {
      const head = 'a'.repeat(40), pr = 54411;
      const policy = loadIncidentPolicy();
      if (!policy) throw Error('incident policy unavailable');
      const at = (minute: number) => new Date(Date.parse('2026-12-24T10:21:00Z') + minute * 60_000);
      const admission = (reviewed: boolean) => reviewAdmission({
        pr, head, title: 'review the landing gate', labels: [], files: ['src/land-graph/plan.ts'], landHold: null,
        pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true,
        reviews: reviewed ? [{ head, verdict: 'PASS', reviewer: 'terra', at: '2026-12-24T10:41:00Z', security: 0, must: 0 }] : [],
        waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
      }, loadReviewHoldPolicy());
      const blocked = admission(false);
      assert.equal(blocked.admit, false);
      assert.equal(blocked.cls, 'review-required');
      const refusal: Refusal = { pr, head, cls: 'review-required', title: 'review the landing gate', fix: 'review current head', owner: { seat: 'OP', basis: 'pr-body' }, coordinator: 'TC' };
      const sent: string[] = [];
      const base = { stateRoot: ctx.universeRoot, policy, openPrs: new Map([[pr, head]]), post: (to: string) => { sent.push(to); } };
      const opened = reconcileIncidents({ ...base, now: at(0), refusals: [refusal], stillBlocked: new Set([pr]) });
      assert.deepEqual(opened.opened, ['pr-54411-review-required']);
      const duplicate = reconcileIncidents({ ...base, now: at(1), refusals: [refusal], stillBlocked: new Set([pr]) });
      assert.deepEqual(duplicate.opened, []);
      const cleared = admission(true);
      assert.equal(cleared.admit, true);
      const closed = reconcileIncidents({ ...base, now: at(20), refusals: [], stillBlocked: new Set() });
      assert.deepEqual(closed.resolved, ['pr-54411-review-required']);
      const cases = readCases(ctx.universeRoot, 'land-refusal');
      const item = cases.find(c => c.id === 'pr-54411-review-required');
      assert.equal(item?.state, 'resolved');
      assert.equal(item?.history.at(-1)?.at, '2026-12-24T10:41:00.000Z');
      assert.equal(closed.acted, 1);
      assert.equal(closed.expired, 0);
      ctx.recorder.event('partial-review-resolution', { opened: opened.opened, resolved: closed.resolved, sent });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
