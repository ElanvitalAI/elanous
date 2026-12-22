// GOAL-LAND-REPAIR-47468-PROOF (0.4.23 P0 · LAND-REPAIR-47468 · #47468 pregate RED · fix landed in #48335 @73076d80).
// S: #47468 was refused for pregate — its triage test imported the policy dynamically and the carried must «앞 지적(직전 head must #1): [core …]»
//    (the 47446 must whose claim holds the edge marker word «주석») was lowered to a delegated edge by the periphery marker.
// A: the real waiver tick (runTriageTick: shipped waiver graph ⊕ triage policy ⊕ admission) over a #47468 FAIL carrying that must:
//   C1 / U1  carried [core …] must on PR 47468 → triaged repair · rule reviewer-core-label · 0 waiver rows · gate stays review-fail.
//   E1       disabling the label rule (the same claim without the reviewer label) falls back to edge#14.0 → the scene pins the label,
//            so a build without reviewer_core_label fails here (observed ≠ expected).
//   E2       an edge-only FAIL on another PR is still delegated (waiver admitted) — the repair is not a blanket block.
// 세 얼굴: 관측 = triaged audit row (rule) ⊕ recorder event `land-repair.47468` · 판단 근거 = review-finding-triage.yaml reviewer_core_label ·
//          수복과 인계 = repair verdict → LAND-REPAIR cell. No shadow mode · the policy is read from YAML (no literals here).
import { classifyFinding, loadReviewTriagePolicy, triageFindings } from '../../../land-graph/review-finding-triage.js';
import type { SimWorldScenario } from '../types.js';
import { runTriageTick, type TriageSample } from './review-fail-auto-classify.js';
import { EDGE_ONLY, fakeBrain } from './review-triage-default-not-edge.js';
import { CARRIED_47446, CLAIM_47446 } from './GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF.js';

const OVER_STRICT = 'DELEGATION:CROWN-1205-1143-OVER-STRICT';
const REPAIRED: TriageSample = { pr: 47468, expect: 'repair', findings: [CARRIED_47446] };

export async function landRepair47468Case() {
  const r = await runTriageTick([REPAIRED, EDGE_ONLY], { recheckLlm: fakeBrain('edge', 2) });
  const gate = (pr: number) => { const a = r.admissionAfter.get(pr); return a ? (a.admit ? `admit:${a.via}` : a.cls) : null; };
  const policy = loadReviewTriagePolicy();
  const observed = {
    verdict: r.verdict.get(REPAIRED.pr) ?? null, rule: (r.triaged.get(REPAIRED.pr) ?? [])[0]?.rule ?? null,
    waived: r.waived, waiverBy: r.waiverBy, gate: gate(REPAIRED.pr), edgeOnlyGate: gate(EDGE_ONLY.pr),
    unlabelled: classifyFinding(CLAIM_47446, policy).rule,
    carriedUnjudged: triageFindings({ findings: [CARRIED_47446], r1: { isCore: () => false, edgeCls: () => null } }, policy).verdict,
  };
  const expected = {
    verdict: 'repair', rule: 'reviewer-core-label', waived: [EDGE_ONLY.pr], waiverBy: [OVER_STRICT],
    gate: 'review-fail', edgeOnlyGate: 'admit:waiver', unlabelled: 'edge#14.0', carriedUnjudged: 'repair',
  };
  return { observed, expected };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47468-PROOF',
  title: '#47468 carried [core …] must is repaired (never delegated) while an edge-only FAIL is still waived',
  async run(ctx) {
    const { observed, expected } = await landRepair47468Case();
    const wrong = Object.keys(expected).filter(k => JSON.stringify((observed as Record<string, unknown>)[k]) !== JSON.stringify((expected as Record<string, unknown>)[k]));
    ctx.recorder.event('land-repair.47468', { observed });
    if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify((observed as Record<string, unknown>)[k])} (want ${JSON.stringify((expected as Record<string, unknown>)[k])})`).join(' · ').slice(0, 900) };
    return { ok: true };
  },
}];
