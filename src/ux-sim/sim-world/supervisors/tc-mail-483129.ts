// TC-MAIL-483129: synthetic request and review ledger only; this cannot approve the real PR.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landedReviewCoreLever, liveJudgePorts } from '../../../kit/elan-organ/self-levers-judge.js';
import { contractReviewEvidence } from '../../../kit/requirement-judge/contract-review.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { simWorldScenarios as batonScenes } from '../ops/update-all-retired-op-seat-baton.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = '57fad1b10307aaaaaaaaaaaaaaaaaaaaaaaaaaaa'; // synthetic suffix, not the real PR head
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-483129',
  title: 'A retired seatless OP pane and its synthetic landed review request',
  async run(ctx) {
    const root = ctx.universeRoot;
    const baton = await batonScenes[0]!.run(ctx);
    if (!baton.ok) return baton;
    const home = join(root, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    // The mail's refusal is input; the lever must produce the request in the real review ledger.
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ queue: [{ cell: 'UPDATE-ALL-RETIRED-OP-SEAT-BATON', lane: 'evidence', why: 'missing r1 core review clear on #48487@57fad1b10307' }] }));
    writeFileSync(join(home, 'pr-facts.json'), JSON.stringify({ 48487: { facts: { pr: 48487, merged: true, landedHead: HEAD } } }));
    const lever = landedReviewCoreLever(liveJudgePorts(root));
    const input = { now: new Date('2026-12-19T10:00:00Z'), flow: { kpi: 'greens', target: 1 }, actor: 'TC' } as Parameters<typeof lever.pull>[0];
    const first = lever.pull(input), second = lever.pull(input);
    const io = liveReviewIo(root);
    if (!io) return { ok: false, diff: 'review ledger policy unreadable' };
    let rows: any[];
    try { rows = readFileSync(join(root, 'stage-ledger', 'review.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
    catch (error) { return { ok: false, diff: `review request unreadable: ${String(error)}` }; }
    if (!first.ok || second.ok || rows.length !== 1 || rows[0]?.meta?.pr !== 48487 || rows[0]?.meta?.head !== HEAD)
      return { ok: false, diff: `synthetic request not recorded exactly once: ${JSON.stringify({ first, second, rows })}` };
    if (contractReviewEvidence(root, 48487, HEAD).reviewCoreClear !== false)
      return { ok: false, diff: 'request without a review must not clear review_core' };
    const model = resourceFacts().review.primary;
    const written = recordReviewResult(io, { pr: 48487, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'pass', coreClear: true, findings: [], securityFindings: [] }, new Date('2026-12-19T10:01:00Z'));
    if (!written.ok || contractReviewEvidence(root, 48487, HEAD).reviewCoreClear !== true)
      return { ok: false, diff: `synthetic clean review did not clear its exact PR and head: ${JSON.stringify({ written, evidence: contractReviewEvidence(root, 48487, HEAD) })}` };
    if (contractReviewEvidence(root, 48487, '57fad1b10307bbbbbbbbbbbbbbbbbbbbbbbbbbbb').reviewCoreClear !== false)
      return { ok: false, diff: 'synthetic review leaked to a different head' };
    ctx.recorder.event('tc-mail-483129.synthetic', { pr: 48487, head: HEAD, request: 'core', review: 'synthetic pass' });
    return { ok: true };
  },
}];
