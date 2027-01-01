import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tickLand, readLedger, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as spot } from './goal-spot-stuck-versions-unknown-178845-proof.js';

const policy = parseReviewHoldPolicy(`
version: 1
require_review:
  pregate_status: [REVIEW_REQUIRED]
  min_candidates: 1
  security4_path_contact: true
clear_verdicts: [pass, warn]
fail_verdicts: [fail]
fail_blocks_head: true
waiver:
  ledger: land-graph/review-waivers.jsonl
  actors: [CROWN, OP]
  delegated_actor_prefix: 'DELEGATION:'
held:
  labels: ['hold:review']
  title_markers: ['[hold:review]']
`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58633-PROOF',
  title: 'The spot proof holds and landing reads the reviewed head',
  async run(ctx) {
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    const head = git('rev-parse', 'HEAD');
    // The history of the old pull request is not asked for: a landing squashes it, so main never holds that commit.
    const proof = await spot[0].run(ctx);
    if (!proof.ok) return proof;
    const facts: ReviewHoldFacts = {
      pr: 58633, head, title: 'spot repair', labels: [], files: ['src/ux-sim/sim-world/supervisors/goal-spot-stuck-versions-unknown-178845-proof.ts'], landHold: null,
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
      reviews: [{ head, verdict: 'pass', reviewer: 'fixture', at: '2026-12-28T00:00:00Z', must: 0 }],
      waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'changed' }),
    };
    const approved = reviewAdmission(facts, policy);
    const failed = reviewAdmission({ ...facts, reviews: [{ head, verdict: 'fail', reviewer: 'fixture', at: '2026-12-28T00:00:00Z', must: 1 }] }, policy);
    if (!approved.admit || failed.admit) return simWorldFailure('Review gate did not distinguish pass and fail');
    const root = join(ctx.universeRoot, 'land-58633');
    const pr: PrInfo = { number: 58633, head, base: 'main', draft: false, state: 'OPEN', title: 'spot repair', author: 'fixture', files: [...facts.files] };
    const receipt: Receipt = { dir: root, rawDir: root, head, host: 'fixture', focused: [facts.files[0]], focusedExit: 0 };
    let lands = 0;
    const deps: LandDeps = { stateRoot: root, now: () => new Date('2026-12-28T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
      listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => { lands++; return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {} };
    const tick = await tickLand(deps);
    const row = readLedger(root).find(r => r.pr === 58633 && r.event === 'landed');
    if (tick.decisions.find(d => d.pr === 58633)?.action !== 'land' || row?.head !== head || lands !== 1) return simWorldFailure('Landing did not record the same head');
    ctx.recorder.event('land-58633', { head, review: 'pass', landed: row.head });
    return { ok: true };
  },
}];
