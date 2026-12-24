import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-54607-REST-REMAINING',
  title: 'The unresolved identity remains visible while review clearance is unmeasured',
  async run(ctx) {
    const result = await runSimWorlds({ worldId: 'ops', seed: ctx.seed, engine: ctx.engine,
      only: 'FU-MAIN-CA3D22C17CABB671BB19', expectBaseFile: null,
      stateRoot: join(ctx.universeRoot, 'prior'), runId: 'prior', isolate: 'inline' });
    const row = result.scenarios[0];
    if (result.scenarios.length !== 1 || row?.expected !== 'red' || row.actual !== 'fail'
        || row.observedReason !== 'failure remains unresolved') {
      return simWorldFailure(`E1: prior scene changed: ${JSON.stringify(result.scenarios)}`, 'prior repair changed');
    }
    // Synthetic review files are read by the landing train's actual review index and admission policy.
    const config = join(ctx.universeRoot, 'reviews');
    const dir = join(config, 'review-results');
    mkdirSync(dir, { recursive: true });
    const oldHead = 'a'.repeat(40), newHead = 'b'.repeat(40);
    const save = (head: string, verdict: 'pass' | 'fail') => writeFileSync(join(dir, `pr-54607-${head.slice(0, 12)}.json`), JSON.stringify({
      pr: '54607', headCommit: head, model: 'sim-reviewer', verdict, reviewed: true, invalid: false,
      at: '2026-12-24T12:00:00Z', findings: [], securityFindings: [], mustFix: verdict === 'fail' ? ['unresolved expectation'] : [], shouldFix: [],
    }));
    const policy = { ...loadReviewHoldPolicy(), absenceDelegation: null };
    const facts = (): ReviewHoldFacts => ({ pr: 54607, head: newHead, title: 'repair', labels: [], files: ['src/ux-sim/repair.ts'], landHold: null,
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: createReviewIndex(config, () => true)(54607), waivers: [],
      carries: () => ({ same: false, unmeasured: false, reason: 'changed' }) });
    save(oldHead, 'fail');
    const missing = reviewAdmission(facts(), policy);
    save(newHead, 'fail');
    const failed = reviewAdmission(facts(), policy);
    save(newHead, 'pass');
    const passed = reviewAdmission(facts(), policy);
    ctx.recorder.event('review-admission', { missing, failed, passed });
    if (missing.admit || failed.admit || !passed.admit || passed.via !== 'clear') {
      return simWorldFailure(`C1/U1: unexpected review admission ${JSON.stringify({ missing, failed, passed })}`, 'review admission mismatch');
    }
    return { ok: true };
  },
}];
