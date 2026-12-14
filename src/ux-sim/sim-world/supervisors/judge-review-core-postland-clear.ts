// JUDGE-REVIEW-CORE-POSTLAND-NEVER-CLEAR (12-13): a general (post-land security) review that writes no securityClear still settles
// the contract's review_core when its core axis is clean · an open core finding or a security finding still holds it · a review
// that rotated out of review.jsonl (10 MB → .1) is still read for its PR×head.
import { renameSync } from 'node:fs';
import { contractReviewEvidence } from '../../../kit/requirement-judge/contract-review.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { recordReviewResult, REVIEW_STAGE } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-REVIEW-CORE-POSTLAND-CLEAR',
  title: 'A post-land general review with a clean core settles review_core; open core or security findings do not',
  async run(ctx) {
    const root = ctx.universeRoot;
    const io = liveReviewIo(root);
    if (!io) return { ok: false, diff: 'review stage policy unreadable' };
    const model = resourceFacts().review.primary;
    const base = 70_000 + ctx.seed * 10;
    const head = (n: number) => n.toString(16).padStart(40, 'a');
    const edge = { text: 'add a regression scene for the empty project', class: 'edge' as const, scene: 'EDGE-EMPTY' };
    const record = (pr: number, verdict: string, extra: Record<string, unknown>) => recordReviewResult(io, {
      pr, head: head(pr), actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict,
      securityFindings: [], ...extra,
    } as Parameters<typeof recordReviewResult>[1], new Date()).ok;
    // the shape terra writes in post-land mode: classified findings · coreClear maybe · never securityClear
    const cases: { pr: number; verdict: string; extra: Record<string, unknown>; want: boolean; why: string }[] = [
      { pr: base + 1, verdict: 'warn', extra: { findings: [edge] }, want: true, why: 'edge-only WARN without coreClear' },
      { pr: base + 2, verdict: 'pass', extra: { findings: [edge], coreClear: true }, want: true, why: 'PASS with coreClear and no securityClear' },
      { pr: base + 3, verdict: 'fail', extra: { findings: [{ text: 'wrong total', class: 'core', scene: 'CORE-TOTAL' }, edge] }, want: false, why: 'open core finding' },
      { pr: base + 4, verdict: 'pass', extra: { findings: [edge], coreClear: true, securityFindings: ['secret-leak: token in log'] }, want: false, why: 'security finding' },
      { pr: base + 5, verdict: 'fail', extra: { findings: [edge] }, want: false, why: 'FAIL verdict without coreClear' },
    ];
    for (const c of cases) if (!record(c.pr, c.verdict, c.extra)) return { ok: false, diff: `record failed: ${c.why}` };
    const got = cases.map(c => ({ ...c, got: contractReviewEvidence(root, c.pr, head(c.pr)).reviewCoreClear }));
    const wrong = got.filter(c => c.got !== c.want);
    if (wrong.length) return { ok: false, diff: `review_core mismatch: ${wrong.map(c => `${c.why} → ${c.got}`).join(' · ')}` };
    // rotation: the live file moves to .1 (as the audit ledger does at 10 MB) and a new live file starts with another PR
    const live = stageLedgerPath(root, REVIEW_STAGE);
    renameSync(live, `${live}.1`);
    if (!record(base + 6, 'warn', { findings: [edge] })) return { ok: false, diff: 'record after rotation failed' };
    const rotated = contractReviewEvidence(root, base + 1, head(base + 1));
    const stillHeld = contractReviewEvidence(root, base + 3, head(base + 3));
    if (!rotated.reviewCoreClear || stillHeld.reviewCoreClear) {
      return { ok: false, diff: `rotated generation: clean ${rotated.reviewCoreClear} (want true) · open core ${stillHeld.reviewCoreClear} (want false)` };
    }
    ctx.recorder.event('judge.review-core.settled', { cases: got.map(c => ({ why: c.why, reviewCoreClear: c.got })), rotated: rotated.reviewCoreClear });
    return { ok: true };
  },
}];
