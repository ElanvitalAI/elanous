// SIM-WORLD judging · J-GOAL-SPEC-CORRECTION (GOAL-SPEC-CORRECTION · JUDGE-LOAD-REDUCTION §2):
// Exercises the DEV-REVIEW-COMMON post-impl producer + GoalSpecLedger across seeds 1..5 on both engines:
//   1. Approved v1 -> v2 correction (with path:line evidence + server-bound explicit scope coordinator) -> PASS on v2
//   2. Protected must (손실/보안/멈춤) weakening without valid approval (or bearer-only / unregistered scope) -> refused
//   3. Second non-edge correction in the same judgment round -> refused
//   4. Edge -> FU move without coordinator approval -> allowed freely with append-only history preserved
import {
  createDevReviewHandlers,
  createGoalSpecLedger,
  type DevReviewPorts,
  type ExplicitScopeCoordinators,
  type GoalSpecCorrectionProposal,
  type PostImplResult,
} from '../../../kit/dev-review/index.js';
import type { BoardRequirement, CriterionDecomposition } from '../../../kit/requirement-judge/index.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const explicitCoordinators: ExplicitScopeCoordinators = {
  TC: ['TC'],
  UX: ['UX'],
  JUD: ['JUD'],
};

const deterministicDecompose = async (_cellId: string, criterion: string): Promise<CriterionDecomposition> => {
  const musts: BoardRequirement[] = [];
  if (criterion.includes('LEGACY-ONLY-REQUIREMENT')) {
    musts.push({ id: 'R1', text: 'LEGACY-ONLY-REQUIREMENT must be satisfied', classification: 'must' });
  } else {
    musts.push({ id: 'R1', text: 'v2 verified receipt observed', classification: 'must' });
  }
  return {
    trusted: true,
    requirements: musts,
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'J-GOAL-SPEC-CORRECTION',
  title: 'DEV-REVIEW-COMMON post-impl enforces v1->v2 approval, protected must guard, 1-per-round cap, and free edge->FU moves',
  devices: [],
  async run(ctx: SimWorldScenarioContext) {
    const seed = ctx.seed;
    const cellId = `CELL-GSC-${seed}`;
    const v1 = `판정식: 시험 우주 시드 ${seed} · LEGACY-ONLY-REQUIREMENT · 필수: 데이터 손실 0 및 보안 4종 검증 및 멈춤 방지 · 엣지: 재시도 힌트`;
    const v2 = `판정식: 시험 우주 시드 ${seed} · v2 verified receipt observed · 필수: 데이터 손실 0 및 보안 4종 검증 및 멈춤 방지 · 엣지: 재시도 힌트`;
    const v2WeakenedMust = `판정식: 시험 우주 시드 ${seed} · v2 verified receipt observed · 엣지: 재시도 힌트`;
    const v3SecondRound = `판정식: 시험 우주 시드 ${seed} · v2 verified receipt observed · 추가 정정 2 · 필수: 데이터 손실 0 및 보안 4종 검증 및 멈춤 방지`;
    const v3EdgeToFu = `판정식: 시험 우주 시드 ${seed} · v2 verified receipt observed · 필수: 데이터 손실 0 및 보안 4종 검증 및 멈춤 방지 · 엣지(FU): 재시도 힌트`;

    const ledger = createGoalSpecLedger();
    ledger.seed(cellId, 'TC', v1, `2026-12-01T00:0${seed}:00.000Z`);

    const ledgerRows: unknown[] = [];
    const ports: DevReviewPorts = {
      writeCriterion: () => true,
      commentPr: () => true,
      appendEvidence: () => true,
      record: (row) => { ledgerRows.push(row); },
      now: () => new Date(`2026-12-01T00:1${seed}:00.000Z`),
      write: true,
    };

    const judgedCriteria: string[] = [];
    const handlers = createDevReviewHandlers({
      ports,
      specLedger: ledger,
      explicitScopeCoordinators: explicitCoordinators,
      decompose: deterministicDecompose,
      judge: async ({ requirements }) => {
        judgedCriteria.push(requirements.map((r) => r.text).join('|'));
        const unmet = requirements.some((r) => r.text.includes('LEGACY-ONLY-REQUIREMENT'));
        return unmet
          ? {
            trusted: true,
            policyVersion: '1',
            requirements: requirements.map((r) => ({
              id: r.id,
              classification: r.classification ?? 'must',
              fulfilled: false,
              evidenceIds: [`PR-${41000 + seed}`],
              reason: 'legacy requirement replaced by v2',
              gap: 'contradicted' as const,
              clause: r.text,
            })),
          }
          : {
            trusted: true,
            policyVersion: '1',
            requirements: requirements.map((r) => ({
              id: r.id,
              classification: r.classification ?? 'must',
              fulfilled: true,
              evidenceIds: [`PR-${41000 + seed}`],
              reason: 'v2 requirement satisfied',
              gap: 'none' as const,
              clause: '',
            })),
          };
      },
    });

    const postCheck = handlers['dev-review-post-check']!;
    const runPost = async (proposal?: GoalSpecCorrectionProposal): Promise<PostImplResult> => {
      const out = await postCheck({
        input: {
          cell: cellId,
          criterion: v1,
          pr: 41000 + seed,
          head: `abc00000000${seed}`,
          facts: { seed, pregate: 'green' },
          ...(proposal ? { specCorrection: proposal } : {}),
        },
        outputs: {},
      } as Parameters<typeof postCheck>[0]);
      return out.result as PostImplResult;
    };

    // Case 2 (before approval): weakening protected must (손실·보안·멈춤) without approval -> refused fail-closed
    const unapprovedWeakening = await runPost({
      cellId,
      scope: 'TC',
      round: 1,
      v1Criterion: v1,
      v2Criterion: v2WeakenedMust,
      reason: 'try dropping protected must clauses without approval',
      evidenceRefs: [`src/kit/dev-review/index.ts:${100 + seed}`],
      weakensProtectedMust: true,
      weakenedCategories: ['data-loss', 'security', 'stop'],
    });
    if (unapprovedWeakening.specCorrectionResult?.ok !== false || unapprovedWeakening.specCorrectionResult.code !== 'coordinator-approval-required') {
      return { ok: false, reason: 'unapproved protected-must weakening was not refused', diff: JSON.stringify(unapprovedWeakening.specCorrectionResult) };
    }
    if (unapprovedWeakening.judgedCriterion !== v1) {
      return { ok: false, reason: 'unapproved proposal leaked into judge criterion', diff: String(unapprovedWeakening.judgedCriterion) };
    }

    // OP msg:212046 security checks: bearer-only (serverBound=false) and unregistered scope (no HQ fallback) -> refused
    const bearerOnly = ledger.applyCorrection(
      {
        cellId,
        scope: 'TC',
        round: 1,
        v1Criterion: v1,
        v2Criterion: v2,
        reason: 'bearer-only actor must fail closed',
        evidenceRefs: [`src/kit/dev-review/index.ts:${110 + seed}`],
        weakensProtectedMust: false,
        approval: {
          principal: { authenticatedSeat: 'TC', serverBound: false },
          reason: 'self-asserted seat',
          approvedAt: `2026-12-01T00:1${seed}:01.000Z`,
        },
      },
      { explicitCoordinators },
    );
    const unregisteredScope = ledger.applyCorrection(
      {
        cellId,
        scope: 'UNKNOWN-SCOPE',
        round: 1,
        v1Criterion: v1,
        v2Criterion: v2,
        reason: 'unknown scope must never default to HQ',
        evidenceRefs: [`src/kit/dev-review/index.ts:${111 + seed}`],
        weakensProtectedMust: false,
        approval: {
          principal: { authenticatedSeat: 'HQ', serverBound: true },
          reason: 'hq fallback attempt',
          approvedAt: `2026-12-01T00:1${seed}:02.000Z`,
        },
      },
      { explicitCoordinators },
    );
    if (bearerOnly.ok || bearerOnly.code !== 'unauthenticated-actor' || unregisteredScope.ok || unregisteredScope.code !== 'unregistered-scope') {
      return { ok: false, reason: 'OP msg:212046 coordinator auth check failed', diff: JSON.stringify({ bearerOnly, unregisteredScope }) };
    }

    // Case 1: valid v1 -> v2 correction approved by server-bound explicit scope coordinator -> judge reads v2 and PASSes
    const approvedV2 = await runPost({
      cellId,
      scope: 'TC',
      round: 1,
      v1Criterion: v1,
      v2Criterion: v2,
      reason: 'post-impl resolution aligns criterion to observed v2 receipt',
      evidenceRefs: [`src/kit/dev-review/goal-spec-correction.ts:${200 + seed}`],
      weakensProtectedMust: false,
      approval: {
        principal: { authenticatedSeat: 'TC', serverBound: true },
        reason: 'verified against implementation path:line',
        approvedAt: `2026-12-01T00:1${seed}:05.000Z`,
      },
    });
    if (approvedV2.specCorrectionResult?.ok !== true || approvedV2.judgedCriterion !== v2 || approvedV2.outcome !== 'clean' || approvedV2.predicted !== 'sign') {
      return { ok: false, reason: 'approved v2 correction did not pass post-impl judgment', diff: JSON.stringify(approvedV2) };
    }

    // Case 3: second non-edge correction in the same round -> refused fail-closed
    const secondInRound = await runPost({
      cellId,
      scope: 'TC',
      round: 1,
      v1Criterion: v2,
      v2Criterion: v3SecondRound,
      reason: 'second correction in same round',
      evidenceRefs: [`src/kit/dev-review/goal-spec-correction.ts:${210 + seed}`],
      weakensProtectedMust: false,
      approval: {
        principal: { authenticatedSeat: 'TC', serverBound: true },
        reason: 'should still be blocked by 1-per-round cap',
        approvedAt: `2026-12-01T00:1${seed}:10.000Z`,
      },
    });
    if (secondInRound.specCorrectionResult?.ok !== false || secondInRound.specCorrectionResult.code !== 'round-limit-exceeded') {
      return { ok: false, reason: 'second correction in round was not refused', diff: JSON.stringify(secondInRound.specCorrectionResult) };
    }

    // Case 4: edge -> FU move in same round without coordinator approval -> allowed freely, history preserved
    const edgeToFu = await runPost({
      cellId,
      scope: 'TC',
      round: 1,
      v1Criterion: v2,
      v2Criterion: v3EdgeToFu,
      reason: 'defer non-blocking edge hint to FU',
      evidenceRefs: [`src/kit/dev-review/goal-spec-correction.ts:${220 + seed}`],
      weakensProtectedMust: false,
      edgeToFuOnly: true,
    });
    if (edgeToFu.specCorrectionResult?.ok !== true || edgeToFu.specCorrectionResult.entry.changeKind !== 'edge-to-fu' || edgeToFu.judgedCriterion !== v3EdgeToFu) {
      return { ok: false, reason: 'free edge->FU move was not accepted', diff: JSON.stringify(edgeToFu.specCorrectionResult) };
    }

    // Verify append-only history preserved v1 -> v2 -> v3(edge-to-fu) verbatim
    const history = ledger.history(cellId);
    if (history.length !== 3 || history[0]!.criterion !== v1 || history[1]!.criterion !== v2 || history[2]!.criterion !== v3EdgeToFu) {
      return { ok: false, reason: 'append-only history corrupted', diff: JSON.stringify(history) };
    }

    ctx.recorder.event('judging:goal-spec-correction', {
      seed,
      cellId,
      historyVersions: history.map((h) => ({ version: h.version, changeKind: h.changeKind, approvedBy: h.approvedBy })),
      judgedCount: judgedCriteria.length,
    });
    return { ok: true };
  },
}];
