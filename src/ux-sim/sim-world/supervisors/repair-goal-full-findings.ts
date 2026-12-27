// A failed review must reach the repair goal with its original evidence intact.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReviewTriagePolicy, triageFindings, triageRepairReasons } from '../../../land-graph/review-finding-triage.js';
import { loadRepairOwnerPolicy, repairGoalRow } from '../../../land-graph/review-reject-owner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-GOAL-FULL-FINDINGS',
  title: 'Repair goals preserve review findings and evidence',
  async run(ctx) {
    const finding = '[core] The real path is not wired. ' + 'Evidence shows the missing handoff. '.repeat(8) + '\n  Fix the second entry point; evidence: src/feature.ts:42.';
    const second = '[core] The retry loses the receipt.\nEvidence: src/feature.ts:73.';
    const root = join(ctx.universeRoot, 'review');
    mkdirSync(root, { recursive: true });
    const ledger = join(root, 'failed.json');
    writeFileSync(ledger, JSON.stringify({ verdict: 'fail', mustFix: [finding, second] }));
    const review = JSON.parse(readFileSync(ledger, 'utf8')) as { mustFix: string[] };
    const triage = triageFindings({ findings: review.mustFix }, loadReviewTriagePolicy());
    const reasons = triageRepairReasons(triage);
    const row = repairGoalRow({ pr: 123, head: 'a'.repeat(40), failAt: null, reasons, info: {
      number: 123, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'fix feature', author: 'sim', headRef: 'fleet/feature', files: ['src/feature.ts', 'src/feature.test.ts'],
    } }, loadRepairOwnerPolicy());
    if (triage.verdict !== 'repair' || reasons.length !== 3 || !row.goal.includes(`core: ${finding}`) || !row.goal.includes(`core: ${second}`)) {
      return simWorldFailure('findings-not-preserved', JSON.stringify({ triage, reasons, goal: row.goal }));
    }
    if (JSON.stringify(row.contract.core[0]?.proof) !== JSON.stringify({ kind: 'sim', ref: 'supervisors/GOAL-LAND-REPAIR-123-PROOF', status: 'new' }) ||
        !row.goal.includes('Create and run the planned scene supervisors/GOAL-LAND-REPAIR-123-PROOF to prove the repair. It must turn green.')) {
      return simWorldFailure('proof-not-actionable', JSON.stringify(row));
    }
    ctx.recorder.event('repair-goal-full-findings:ok', { findings: 2 });
    return { ok: true };
  },
}];
