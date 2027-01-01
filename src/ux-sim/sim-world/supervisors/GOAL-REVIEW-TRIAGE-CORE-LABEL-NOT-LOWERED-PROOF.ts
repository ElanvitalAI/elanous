// GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF (0.4.18 P0 · OP 12-17 · #47446).
// S: 12-17 09:00Z terra FAILed #47446 @16d671a3 with one must labelled «[core scene=land/STALE-BASE-REVERT-STRING-LITERAL-COLLISION]».
//    Its claim says «문자열·주석 내부도 정규화하므로 … 이동으로 오인한다»; the edge marker «주석» (review-finding-triage.yaml edge#14.0)
//    classified it edge → delegate (09:06) → DELEGATION:CROWN-1205-1143-OVER-STRICT waiver → the train landed the FAIL head (09:14).
// A: the reviewer's own core label on a must is core (review-finding-triage.yaml reviewer_core_label) — no periphery marker lowers it.
//   C1 / U1  the real waiver graph (runTriageTick: runReviewWaiver ⊕ shipped waiver ⊕ triage policies ⊕ the admission over the FAIL
//            and the waiver rows the tick writes): the 47446 must → triaged repair · rule reviewer-core-label · 0 waiver rows · the gate
//            stays review-fail.
//   E1       the same claim without the reviewer label still meets the edge marker (edge#14.0): the label — not the wording — decides.
//   E2       an edge-only FAIL on another PR is still delegated (DELEGATION:CROWN-1205-1143-OVER-STRICT · admitted).
//   C2       (#47468 r1) the same must re-raised on a later head («앞 지적(직전 head must #1): [core …]») with an r1 evaluation that never
//            judged it → repair (rule reviewer-core-label) · a current core label also blocks if r1 rejected it as an edge.
//   E1       the claim fits an edge line of the cell's contract: the label still decides.
//   C3       (OP 12-17 · neon) a carried [core …] must worded as an evidence request (a carry_over.keep class) → repair · 0 lowered ·
//            the same claim repeated WITHOUT the label after a labelled earlier must → repair (rule carry-inherited-core) · the label
//            anywhere in the text (not only at the start) is core.
// 세 얼굴: 관측 = triaged audit row (rule reviewer-core-label) · 판단 근거 = review-finding-triage.yaml reviewer_core_label ·
//          수복과 인계 = repair verdict → LAND-REPAIR (the hand fixes the core on a new head). No shadow mode.
import { classifyFinding, loadReviewTriagePolicy, triageFindings } from '../../../land-graph/review-finding-triage.js';
import type { SimWorldScenario } from '../types.js';
import { runTriageTick, type TriageSample } from './review-fail-auto-classify.js';
import { EDGE_ONLY } from './review-triage-default-not-edge.js';

const OVER_STRICT = 'DELEGATION:CROWN-1205-1143-OVER-STRICT';
/** The 12-17 must, shape kept (the reviewer's core label ⊕ a claim that contains the edge marker word «주석»). */
export const CLAIM_47446 = '`src/land-guard/stale-base-revert.ts`의 `moveKey`는 문자열·주석 내부도 정규화하므로, main의 `const x = "this.foo";`를 옛 `const x = "this[\'foo\']";`로 되돌린 줄을 이동으로 오인한다. 이런 서로 다른 줄을 moved ratio 이상으로 재추가하는 실제 Git 저장소 회귀시험을 양 방향으로 추가하라.';
export const MUST_47446 = `[core scene=land/STALE-BASE-REVERT-STRING-LITERAL-COLLISION] ${CLAIM_47446}`;
/** The must re-raised by the delta review on a later head (carry prefix · #47468 r1). */
export const CARRIED_47446 = `앞 지적(직전 head must #1): ${MUST_47446}`;
/** An evidence request (proof-request · a carry_over.keep class) — the words the keep path would lower. */
const PROOF_ASK = '장면을 추가하라. 시험은 실제 진입점을 검증하지 않는다.';
/** A finding that repeats an edge line of the cell's own contract nearly word for word. */
const CONTRACT = { core: ['the weekly report names every landed cell'], edges: ['a retired worker keeps its lease until the holder confirms the return'] } as const;
const CONTRACT_EDGE_CLAIM = 'a retired worker keeps its lease until the holder confirms the return: this is broken';
const LABELLED: TriageSample = { pr: 47446, expect: 'repair', findings: [MUST_47446] };

export async function coreLabelCase() {
  const r = await runTriageTick([LABELLED, EDGE_ONLY]);
  const gate = (pr: number) => { const a = r.admissionAfter.get(pr); return a ? (a.admit ? `admit:${a.via}` : a.cls) : null; };
  const policy = loadReviewTriagePolicy();
  const observed = {
    verdict: r.verdict.get(LABELLED.pr) ?? null, rule: (r.triaged.get(LABELLED.pr) ?? [])[0]?.rule ?? null,
    waived: r.waived, waiverBy: r.waiverBy, gate: gate(LABELLED.pr), edgeOnlyGate: gate(EDGE_ONLY.pr),
    unlabelled: classifyFinding(CLAIM_47446, policy).rule,
    carriedUnjudged: triageFindings({ findings: [CARRIED_47446], r1: { isCore: () => false, edgeCls: () => null } }, policy).verdict,
    carriedRejected: triageFindings({ findings: [CARRIED_47446], r1: { isCore: () => false, edgeCls: () => 'edge' } }, policy).verdict,
    carriedRejectedUnlabelled: triageFindings({ findings: [`앞 지적(직전 head must #1): ${CLAIM_47446}`], r1: { isCore: () => false, edgeCls: () => 'edge' } }, policy).verdict,
    keepCarried: triageFindings({ findings: [`앞 지적(직전 head must #2): [core scene=x/Y] ${PROOF_ASK}`] }, policy).verdict,
    keepBare: classifyFinding(PROOF_ASK, policy).cls,
    midLabel: classifyFinding(`1) 리뷰 원문 — [core scene=x/Y] ${PROOF_ASK}`, policy).cls,
    // E1 — the same words fit an edge line of the cell's contract: without the label they are that edge, with it they stay core, also when carried.
    contractEdge: classifyFinding(CONTRACT_EDGE_CLAIM, policy, CONTRACT).rule,
    contractEdgeLabelled: classifyFinding(`[core scene=x/Y] ${CONTRACT_EDGE_CLAIM}`, policy, CONTRACT).rule,
    contractEdgeVerdict: triageFindings({ findings: [`앞 지적(직전 head must #1): [core scene=x/Y] ${CONTRACT_EDGE_CLAIM} 주석 · 로그`], contract: CONTRACT }, policy).verdict,
    inherited: triageFindings({ findings: [PROOF_ASK], prior: { must: [`[core scene=x/Y] ${PROOF_ASK}`], same: () => true } }, policy).findings.map(f => f.rule),
  };
  const expected = {
    verdict: 'repair', rule: 'reviewer-core-label',
    waived: [EDGE_ONLY.pr], waiverBy: [OVER_STRICT], gate: 'review-fail', edgeOnlyGate: 'admit:waiver',
    unlabelled: 'edge#14.0',
    carriedUnjudged: 'repair', carriedRejected: 'repair', carriedRejectedUnlabelled: 'delegate',
    contractEdge: 'contract-edge-line', contractEdgeLabelled: 'reviewer-core-label', contractEdgeVerdict: 'repair',
    keepCarried: 'repair', keepBare: 'proof-request', midLabel: 'core', inherited: ['carry-inherited-core'],
  };
  return { observed, expected };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF',
  title: 'A must the reviewer labelled core is never lowered to a delegated edge by a periphery marker word',
  async run(ctx) {
    const { observed, expected } = await coreLabelCase();
    const wrong = Object.keys(expected).filter(k => JSON.stringify((observed as Record<string, unknown>)[k]) !== JSON.stringify((expected as Record<string, unknown>)[k]));
    ctx.recorder.event('review.core-label-not-lowered', { observed });
    if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify((observed as Record<string, unknown>)[k])} (want ${JSON.stringify((expected as Record<string, unknown>)[k])})`).join(' · ').slice(0, 900) };
    return { ok: true };
  },
}];
