import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
// Synthetic replay only: the suffix is fictional and is not evidence about the real PR head.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { landedReviewCoreLever, liveJudgePorts } from '../../../kit/elan-organ/self-levers-judge.js';
import { contractReviewEvidence } from '../../../kit/requirement-judge/contract-review.js';
import { judgeRequestWaits } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, projectReviewLedger, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = '96fcb8cd521e0000000000000000000000000000'; // fictional full head for the fake land device
const WHEN = new Date('2026-12-19T00:10:00Z');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-483294', title: 'A synthetic core review request is cleared only by a matching finished review',
  async run(ctx) {
    const root = ctx.universeRoot;
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 483294, from: 'REVIEW-LOOP', kind: 'request', at: WHEN.toISOString(), body: '[판정 집사 · 필수 반송] TC-MAIL-425266: 필수 1 반송: Complete review_core — missing r1 core review clear on #48110@96fcb8cd521e. 서명하지 않음 — 채우면 다음 틱에 다시 판정.' };
    const goals: string[] = [];
    let acked = false; let replies = 0;
    const port = ctx.recorder.wrapSeams({ unread: () => acked ? [] : [mail], ack: () => { acked = true; }, reply: () => { replies++; }, fileGoal: (id: string) => { goals.push(id); return id; } });
    intakeOrganMail(organ, convenerOf(organ).agent!, root, WHEN, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, root, WHEN, port);
    const mailRows = readRx(prescriptionsPath(root, organ.id)).filter(r => r.id === 'tc:mail#483294');
    if (acked || replies || goals.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return { ok: false, diff: 'mail must remain unread with one open row' };
    mkdirSync(join(root, 'loop-agents', 'judge-butler'), { recursive: true });
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const why = 'Complete review_core — missing r1 core review clear on #48110@96fcb8cd521e';
    writeFileSync(join(root, 'loop-agents', 'judge-butler', 'last-tick.json'), JSON.stringify({ queue: [{ cell: 'TC-MAIL-425266', lane: 'evidence', reason: 'sign-refused', why, since: WHEN.toISOString() }], signRefused: [{ cell: 'TC-MAIL-425266', why }] }));
    const lever = landedReviewCoreLever(liveJudgePorts(root));
    const pullContext = { now: WHEN, actor: 'JUDGE-BUTLER', flow: { kpi: 'greens_per_hour', dir: 'at_least' as const, value: 2, target: 10 } };
    if (lever.pull(pullContext).ok) return { ok: false, diff: 'unresolved head must not trigger review' };
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), JSON.stringify({ at: WHEN.toISOString(), mode: 'live', pr: 48110, head: HEAD, event: 'landed' }) + '\n');
    if (!lever.pull(pullContext).ok || lever.pull(pullContext).ok) return { ok: false, diff: 'expected exactly one request' };
    const read = () => { const r = fileReviewLedgerStore(root).read(); return r.ok ? projectReviewLedger(r.rows) : null; };
    const pending = read();
    if (!pending || judgeRequestWaits(pending).map(w => `${w.pr}@${w.head}:${w.scope}:${w.cell}`).join() !== `48110@${HEAD}:core:TC-MAIL-425266`) return { ok: false, diff: 'review loop did not receive core request' };
    if (contractReviewEvidence(root, 48110, HEAD).reviewCoreClear) return { ok: false, diff: 'pending request falsely cleared review' };
    const io = liveReviewIo(root);
    if (!io) return { ok: false, diff: 'review policy unreadable' };
    const model = resourceFacts().review.primary;
    // Fake outside reviewer: this is not a real review or a clearance for the actual head.
    const result = recordReviewResult(io, { pr: 48110, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'pass', findings: [], securityFindings: [], coreClear: true }, WHEN);
    if (!result.ok) return { ok: false, diff: 'review result write failed' };
    const next = read();
    if (!next || judgeRequestWaits(next).length !== 0 || contractReviewEvidence(root, 48110, HEAD).reviewCoreClear !== true) return { ok: false, diff: 'matching review did not clear next evaluation' };
    if (contractReviewEvidence(root, 48110, 'f'.repeat(40)).reviewCoreClear) return { ok: false, diff: 'wrong head falsely cleared review' };
    ctx.recorder.event('synthetic.review-core.clear', { pr: 48110, fictionalHead: HEAD });
    return { ok: true };
  },
}];
