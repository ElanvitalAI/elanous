// Security review waits: exercise the shipped admission and status readers with synthetic PRs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { loadReviewHoldPolicy, LAND_REVIEW_HOLD_POLICY_FILE, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { loadR1EvalPolicy, writeR1Status } from '../../../kit/review-loop/r1-eval.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SECURITY-POST-LAND-METRIC-ALIGN', title: 'Security review waits and policy alignment',
  async run(ctx) {
    const policy = loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE);
    if (policy.security4PathContact || policy.requireStatuses.length !== 0) return simWorldFailure('policy mismatch', 'security review must be post-land');
    const head = 'a'.repeat(40);
    const base: ReviewHoldFacts = { pr: 1, head, title: 'synthetic', labels: [], files: ['src/pty/registry.ts'], landHold: null,
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, postLand: true, reviews: [], waivers: [],
      carries: () => ({ same: false, unmeasured: false, reason: 'changed' }), now: Date.parse('2026-12-20T00:00:00Z') };
    const scoped = { ...policy, absenceDelegation: null };
    for (const pr of [1, 2]) { const result = reviewAdmission({ ...base, pr }, scoped); if (!result.admit) return simWorldFailure('unexpected wait', JSON.stringify(result)); }
    const defect = reviewAdmission({ ...base, pr: 3, reviews: [{ head, verdict: 'fail', reviewer: 'sim', at: '2026-12-20T00:00:00Z', must: 1, security: 0, proof: { findings: [{ text: 'real defect', class: 'core' }] }, settled: false }]  }, scoped);
    if (defect.admit) return simWorldFailure('core defect admitted', 'real core must remain pinned');
    const p = loadR1EvalPolicy();
    const path = join(ctx.universeRoot, p.metric.landLedger); mkdirSync(dirname(path), { recursive: true });
    const at = '2026-12-20T00:00:00Z';
    writeFileSync(path, JSON.stringify({ at, event: 'decision', action: 'wait', cls: 'review-required', pr: 1, head, why: 'security-4 auth:src/pty/registry.ts' }) + '\n');
    const status = writeR1Status(ctx.universeRoot, p, new Date(at));
    if (status.pre_land_security_waits !== 1 || status.pre_land_security_wait_rows?.[0]?.policy_key !== 'land-review-hold.yaml#require_review.security4_path_contact') return simWorldFailure('metric mismatch', JSON.stringify(status));
    return { ok: true };
  },
}];
