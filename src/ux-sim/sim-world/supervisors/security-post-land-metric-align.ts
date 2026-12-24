// Security review waits: exercise the shipped admission and status readers with synthetic PRs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { loadReviewHoldPolicy, LAND_REVIEW_HOLD_POLICY_FILE, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { loadR1EvalPolicy, writeR1Status } from '../../../kit/review-loop/r1-eval.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { measureSecurityScores } from './security-post-land-score-measure.js';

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
    const conflict = reviewAdmission({ ...base, postLand: false }, { ...scoped, security4PathContact: true });
    if (conflict.admit || conflict.cls !== 'review-required') return simWorldFailure(`conflicting pre-land security policy expected review-required, observed ${JSON.stringify(conflict)}`, 'C2 conflicting policy behavior');
    const aligned = reviewAdmission({ ...base, postLand: false }, scoped);
    if (!aligned.admit) return simWorldFailure(`aligned policy expected admission without security review, observed ${JSON.stringify(aligned)}`, 'C2 shipped policy behavior');
    for (const pr of [1, 2]) { const result = reviewAdmission({ ...base, pr }, scoped); if (!result.admit) return simWorldFailure('unexpected wait', JSON.stringify(result)); }
    const scores = await measureSecurityScores(ctx.universeRoot);
    if (scores) return simWorldFailure(scores, 'U1 real land tick and post-land score path');
    const defect = reviewAdmission({ ...base, pr: 3, reviews: [{ head, verdict: 'fail', reviewer: 'sim', at: '2026-12-20T00:00:00Z', must: 1, security: 0, proof: { findings: [{ text: 'real defect', class: 'core' }] }, settled: false }]  }, scoped);
    if (defect.admit) return simWorldFailure('core defect admitted', 'real core must remain pinned');
    const p = loadR1EvalPolicy();
    const path = join(ctx.universeRoot, p.metric.landLedger); mkdirSync(dirname(path), { recursive: true });
    const at = '2026-12-20T00:00:00Z';
    writeFileSync(path, JSON.stringify({ at, event: 'decision', action: 'wait', cls: 'review-required', pr: 1, head, why: 'security-4 auth:src/pty/registry.ts' }) + '\n');
    const status = writeR1Status(ctx.universeRoot, p, new Date(at));
    if (status.pre_land_security_waits !== 1 || status.pre_land_security_wait_rows?.[0]?.policy_key !== 'land-review-hold.yaml#require_review.security4_path_contact') return simWorldFailure('metric mismatch', JSON.stringify(status));
    if (p.metric.preLandSecurityWaitsMax !== 0) return simWorldFailure(`security wait target expected 0, observed ${p.metric.preLandSecurityWaitsMax}`, 'C1 configured target');
    appendLedger(ctx.universeRoot, { at, mode: 'live', event: 'decision', action: 'refuse', cls: 'review-required', pr: 2, head, why: 'security-4 auth:src/pty/registry.ts' });
    const refused = writeR1Status(ctx.universeRoot, p, new Date(at));
    if (refused.pre_land_security_waits !== 2 || refused.pre_land_security_wait_rows?.find(row => row.pr === 2)?.policy_key !== 'land-review-hold.yaml#require_review.security4_path_contact') return simWorldFailure(`security waits including refusal expected 2 with policy key, observed ${refused.pre_land_security_waits} and ${JSON.stringify(refused.pre_land_security_wait_rows)}`, 'C1 refusal');
    return { ok: true };
  },
}];
