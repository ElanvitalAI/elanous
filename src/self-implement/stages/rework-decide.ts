// SI-STAGE-REWORK-DECIDE (0.4.12 P1 · W2 2c): executable `Stage<ReworkDecideStageAsk, ReworkDecideStageResult>`
// for the self-implement rework-decision stage. Evaluates adaptive rework caps, supervisor budget verdicts
// (EXTEND / SUFFICIENT / UNCONVERGEABLE / CONTRACT-CONFLICT), impossible-evidence reclassification, and
// escalation tier, emitting a serializable `StatePatch` for `RunState.rework` and `RunState.supervisor`.
import type { ReworkBudgetVerdict } from '../run-outcome.js';
import {
  appendReworkHistory,
  applyReworkBudgetDecision,
  parseContractConflictRelaxation,
  parseReworkBudgetDecision,
  reclassifyImpossibleEvidence,
  resolveAdaptiveMaxReworkDecision,
  resolveEscalateTier,
  resolveReworkBudgetCarry,
  stripReworkBudgetHeaders,
  type AdaptiveReworkDecision,
  type ContractConflictDisposition,
  type ContractConflictRelaxation,
  type EscalateTier,
} from '../rework-policy.js';
import type { ReworkSource } from './context.js';
import type { Stage, StageExit, StageInput, StageOutput, StatePatch } from './envelope.js';

export interface ReworkSupervisorDecisionInput {
  readonly verdict: ReworkBudgetVerdict;
  readonly reason: string;
}

export interface ReworkDecideStageAsk {
  readonly round?: number;
  readonly baseMaxRework: number;
  readonly hardCap?: number;
  readonly kind?: ReworkSource;
  readonly note?: string;
  readonly judgeNote?: string;
  readonly failCounts?: readonly number[];
  readonly currentFailCount?: number;
  readonly reviewFindingHistory?: readonly (readonly string[] | undefined)[];
  readonly history?: readonly string[];
  readonly recordHistory?: boolean;
  readonly priorJudgedEffectiveMax?: number | null;
  readonly previousVerdict?: ReworkBudgetVerdict | null;
  readonly shadowStop?: boolean;
  readonly gateBaselineOnly?: boolean;
  readonly unresolvedClassification?: boolean;
  readonly diagnosis?: string;
  readonly supervisorDecision?: ReworkSupervisorDecisionInput;
  readonly diagnose?: (input: {
    readonly round: number;
    readonly kind: ReworkSource;
    readonly note: string;
    readonly effectiveMax: number;
    readonly priorHistory: readonly string[];
  }) => Promise<string | ReworkSupervisorDecisionInput | undefined> | string | ReworkSupervisorDecisionInput | undefined;
}

export interface ReworkDecideStageResult {
  readonly stage: 'rework-decide';
  readonly round: number;
  readonly kind: ReworkSource;
  readonly effectiveMax: number;
  readonly judgedEffectiveMax: number | null;
  readonly stop: boolean;
  readonly budgetExit: 'continue' | 'proceed' | 'blocked';
  readonly applied: boolean;
  readonly shadowed: boolean;
  readonly wouldExit: 'proceed' | 'blocked' | null;
  readonly verdict: ReworkBudgetVerdict | null;
  readonly reason: string;
  readonly cleanedDiagnosis: string;
  readonly escalateTier: EscalateTier;
  readonly adaptive: AdaptiveReworkDecision;
  readonly impossibleEvidenceReclassified: boolean;
  readonly impossibleEvidenceMarkers: readonly string[];
  readonly contractConflictDisposition: ContractConflictDisposition | null;
  readonly contractConflictRelaxation: ContractConflictRelaxation | null;
  readonly consecutiveUnresolvedBudget: number;
  readonly nextHistory: readonly string[];
  readonly nextFailCounts: readonly number[];
}

export interface ReworkDecisionEvaluation {
  readonly exit: StageExit;
  readonly outcome:
    | 'rework'
    | 'extended-rework'
    | 'contract-conflict'
    | 'proceed'
    | 'unconvergeable'
    | 'budget-exhausted'
    | 'invalid-rework-input';
  readonly result: ReworkDecideStageResult;
}

export interface EvaluateReworkDecisionInput {
  readonly round: number;
  readonly baseMaxRework: number;
  readonly hardCap: number;
  readonly kind: ReworkSource;
  readonly note: string;
  readonly judgeNote: string;
  readonly failCounts: readonly number[];
  readonly reviewFindingHistory: readonly (readonly string[] | undefined)[];
  readonly history: readonly string[];
  readonly recordHistory: boolean;
  readonly priorJudgedEffectiveMax: number | null;
  readonly previousVerdict: ReworkBudgetVerdict | null;
  readonly priorConsecutiveUnresolvedBudget: number;
  readonly shadowStop: boolean;
  readonly gateBaselineOnly: boolean;
  readonly unresolvedClassification: boolean;
  readonly rawDiagnosis?: string;
  readonly explicitDecision?: ReworkSupervisorDecisionInput;
}

function emptyAdaptiveDecision(hardCap: number): AdaptiveReworkDecision {
  return resolveAdaptiveMaxReworkDecision(0, [], Math.max(0, hardCap), []);
}

/**
 * Pure W2 2c rework-decision classifier:
 * - Validates `round`, `baseMaxRework`, and `hardCap` (fail-closed `invalid-rework-input`).
 * - Applies `resolveAdaptiveMaxReworkDecision`, `reclassifyImpossibleEvidence`, `parseReworkBudgetDecision`,
 *   `applyReworkBudgetDecision`, `resolveReworkBudgetCarry`, and `resolveEscalateTier`.
 * - Maps terminal/continue outcomes to `StageExit`:
 *   - `SUFFICIENT` stop (`exit === 'proceed'`) -> `exit: 'done'`, `outcome: 'proceed'`
 *   - `UNCONVERGEABLE` stop (`exit === 'blocked'`) -> `exit: 'needs-human'`, `outcome: 'unconvergeable'`
 *   - `CONTRACT-CONFLICT` -> `exit: 'rework'`, `outcome: 'contract-conflict'`
 *   - `round >= effectiveMax` with no stop -> `exit: 'needs-human'`, `outcome: 'budget-exhausted'`
 *   - otherwise -> `exit: 'rework'`, `outcome: 'extended-rework' | 'rework'`
 */
export function evaluateReworkDecision(input: EvaluateReworkDecisionInput): ReworkDecisionEvaluation {
  if (!Number.isSafeInteger(input.round) || input.round < 0) {
    return {
      exit: 'failed',
      outcome: 'invalid-rework-input',
      result: {
        stage: 'rework-decide',
        round: 0,
        kind: input.kind,
        effectiveMax: 0,
        judgedEffectiveMax: input.priorJudgedEffectiveMax,
        stop: true,
        budgetExit: 'blocked',
        applied: false,
        shadowed: false,
        wouldExit: null,
        verdict: null,
        reason: `invalid round: ${String(input.round)}`,
        cleanedDiagnosis: '',
        escalateTier: 'none',
        adaptive: emptyAdaptiveDecision(0),
        impossibleEvidenceReclassified: false,
        impossibleEvidenceMarkers: [],
        contractConflictDisposition: null,
        contractConflictRelaxation: null,
        consecutiveUnresolvedBudget: input.priorConsecutiveUnresolvedBudget,
        nextHistory: [...input.history],
        nextFailCounts: [...input.failCounts],
      },
    };
  }
  if (!Number.isSafeInteger(input.baseMaxRework) || input.baseMaxRework < 0) {
    return {
      exit: 'failed',
      outcome: 'invalid-rework-input',
      result: {
        stage: 'rework-decide',
        round: input.round,
        kind: input.kind,
        effectiveMax: 0,
        judgedEffectiveMax: input.priorJudgedEffectiveMax,
        stop: true,
        budgetExit: 'blocked',
        applied: false,
        shadowed: false,
        wouldExit: null,
        verdict: null,
        reason: `invalid baseMaxRework: ${String(input.baseMaxRework)}`,
        cleanedDiagnosis: '',
        escalateTier: 'none',
        adaptive: emptyAdaptiveDecision(0),
        impossibleEvidenceReclassified: false,
        impossibleEvidenceMarkers: [],
        contractConflictDisposition: null,
        contractConflictRelaxation: null,
        consecutiveUnresolvedBudget: input.priorConsecutiveUnresolvedBudget,
        nextHistory: [...input.history],
        nextFailCounts: [...input.failCounts],
      },
    };
  }
  if (!Number.isSafeInteger(input.hardCap) || input.hardCap < 0) {
    return {
      exit: 'failed',
      outcome: 'invalid-rework-input',
      result: {
        stage: 'rework-decide',
        round: input.round,
        kind: input.kind,
        effectiveMax: 0,
        judgedEffectiveMax: input.priorJudgedEffectiveMax,
        stop: true,
        budgetExit: 'blocked',
        applied: false,
        shadowed: false,
        wouldExit: null,
        verdict: null,
        reason: `invalid hardCap: ${String(input.hardCap)}`,
        cleanedDiagnosis: '',
        escalateTier: 'none',
        adaptive: emptyAdaptiveDecision(0),
        impossibleEvidenceReclassified: false,
        impossibleEvidenceMarkers: [],
        contractConflictDisposition: null,
        contractConflictRelaxation: null,
        consecutiveUnresolvedBudget: input.priorConsecutiveUnresolvedBudget,
        nextHistory: [...input.history],
        nextFailCounts: [...input.failCounts],
      },
    };
  }

  const nextHistory = input.recordHistory && input.judgeNote.trim()
    ? appendReworkHistory(input.history, input.judgeNote)
    : [...input.history];
  const priorHistory = input.recordHistory && input.judgeNote.trim()
    ? input.history
    : nextHistory.slice(0, Math.max(0, nextHistory.length - 1));

  const adaptive = resolveAdaptiveMaxReworkDecision(
    input.baseMaxRework,
    input.failCounts,
    input.hardCap,
    input.reviewFindingHistory,
  );
  const baselineEffectiveMax = Math.min(
    input.hardCap,
    Math.max(adaptive.maxRework, input.priorJudgedEffectiveMax ?? 0),
  );

  let effectiveRawDiagnosis = input.rawDiagnosis ?? '';
  let impossibleEvidenceReclassified = false;
  let impossibleEvidenceMarkers: readonly string[] = [];
  if (effectiveRawDiagnosis) {
    const reclassified = reclassifyImpossibleEvidence(effectiveRawDiagnosis, input.judgeNote || input.note);
    effectiveRawDiagnosis = reclassified.response;
    impossibleEvidenceReclassified = reclassified.applied;
    impossibleEvidenceMarkers = reclassified.markers;
  }

  let consecutiveUnresolvedBudget = input.priorConsecutiveUnresolvedBudget;
  let parsedDecision: ReworkSupervisorDecisionInput | undefined = input.explicitDecision;
  if (!parsedDecision && effectiveRawDiagnosis) {
    parsedDecision = parseReworkBudgetDecision(effectiveRawDiagnosis);
  }
  if (input.unresolvedClassification) {
    consecutiveUnresolvedBudget += 1;
    if (consecutiveUnresolvedBudget >= 2) {
      parsedDecision = {
        verdict: 'UNCONVERGEABLE',
        reason: 'rework-budget classification unresolved ×2',
      };
    } else {
      parsedDecision = undefined;
    }
  } else if (parsedDecision) {
    consecutiveUnresolvedBudget = 0;
  }

  const effectiveShadowStop = consecutiveUnresolvedBudget >= 2 ? false : input.shadowStop;
  const budgetDecision = applyReworkBudgetDecision(
    baselineEffectiveMax,
    parsedDecision,
    input.hardCap,
    input.kind,
    priorHistory.length,
    effectiveShadowStop,
    input.previousVerdict ?? undefined,
    input.gateBaselineOnly,
  );
  const carriedEffectiveMax = resolveReworkBudgetCarry(
    parsedDecision,
    budgetDecision.effectiveMax,
    input.priorJudgedEffectiveMax ?? undefined,
    Boolean(budgetDecision.shadowed),
  );
  const escalateTier = resolveEscalateTier(input.round, budgetDecision.effectiveMax, input.kind);
  const cleanedDiagnosis = stripReworkBudgetHeaders(effectiveRawDiagnosis);
  const contractConflictRelaxation = parsedDecision?.verdict === 'CONTRACT-CONFLICT'
    ? (parseContractConflictRelaxation(effectiveRawDiagnosis) ?? null)
    : null;

  let exit: StageExit;
  let outcome: ReworkDecisionEvaluation['outcome'];
  let reason: string;

  if (budgetDecision.stop && budgetDecision.exit === 'proceed') {
    exit = 'done';
    outcome = 'proceed';
    reason = parsedDecision?.reason ?? 'rework budget decision sufficient to proceed';
  } else if (budgetDecision.stop && budgetDecision.exit === 'blocked') {
    exit = 'needs-human';
    outcome = 'unconvergeable';
    reason = parsedDecision?.reason ?? 'rework budget decision unconvergeable';
  } else if (parsedDecision?.verdict === 'CONTRACT-CONFLICT') {
    exit = 'rework';
    outcome = 'contract-conflict';
    reason = parsedDecision.reason;
  } else if (input.round >= budgetDecision.effectiveMax) {
    exit = 'needs-human';
    outcome = 'budget-exhausted';
    reason = parsedDecision?.reason
      ? `rework budget exhausted (${input.round}/${budgetDecision.effectiveMax}): ${parsedDecision.reason}`
      : `rework budget exhausted (${input.round}/${budgetDecision.effectiveMax})`;
  } else if (parsedDecision?.verdict === 'EXTEND' && budgetDecision.applied) {
    exit = 'rework';
    outcome = 'extended-rework';
    reason = parsedDecision.reason;
  } else {
    exit = 'rework';
    outcome = 'rework';
    reason = parsedDecision?.reason ?? `continue rework (${input.round}/${budgetDecision.effectiveMax}; adaptive=${adaptive.reason})`;
  }

  return {
    exit,
    outcome,
    result: {
      stage: 'rework-decide',
      round: input.round,
      kind: input.kind,
      effectiveMax: budgetDecision.effectiveMax,
      judgedEffectiveMax: carriedEffectiveMax ?? null,
      stop: budgetDecision.stop,
      budgetExit: budgetDecision.exit,
      applied: budgetDecision.applied,
      shadowed: Boolean(budgetDecision.shadowed),
      wouldExit: budgetDecision.wouldExit ?? null,
      verdict: parsedDecision?.verdict ?? null,
      reason,
      cleanedDiagnosis,
      escalateTier,
      adaptive,
      impossibleEvidenceReclassified,
      impossibleEvidenceMarkers,
      contractConflictDisposition: budgetDecision.contractConflictDisposition ?? null,
      contractConflictRelaxation,
      consecutiveUnresolvedBudget,
      nextHistory,
      nextFailCounts: [...input.failCounts],
    },
  };
}

function buildReworkDecidePatch(
  result: ReworkDecideStageResult,
  note: string,
  judgeNote: string,
  priorSupervisor: StageInput<ReworkDecideStageAsk>['prior']['supervisor'] | undefined,
): StatePatch {
  const lastVerdict = result.verdict ?? priorSupervisor?.lastVerdict ?? null;
  const lastReason = result.verdict ? result.reason : (priorSupervisor?.lastReason ?? null);
  const lastParsedVerdict = result.verdict ?? priorSupervisor?.lastParsedVerdict ?? null;
  const lastParsedReason = result.verdict ? result.reason : (priorSupervisor?.lastParsedReason ?? null);
  return [
    { op: 'set', path: ['rework', 'kind'], value: result.kind },
    { op: 'set', path: ['rework', 'note'], value: note },
    { op: 'set', path: ['rework', 'judgeNote'], value: judgeNote },
    { op: 'set', path: ['rework', 'history'], value: [...result.nextHistory] },
    { op: 'set', path: ['rework', 'failCounts'], value: [...result.nextFailCounts] },
    { op: 'set', path: ['rework', 'consecutiveUnresolvedBudget'], value: result.consecutiveUnresolvedBudget },
    { op: 'set', path: ['supervisor', 'lastVerdict'], value: lastVerdict },
    { op: 'set', path: ['supervisor', 'lastReason'], value: lastReason },
    { op: 'set', path: ['supervisor', 'lastReworkVerdict'], value: result.verdict },
    { op: 'set', path: ['supervisor', 'judgedEffectiveMax'], value: result.judgedEffectiveMax },
    { op: 'set', path: ['supervisor', 'lastParsedVerdict'], value: lastParsedVerdict },
    { op: 'set', path: ['supervisor', 'lastParsedReason'], value: lastParsedReason },
  ];
}

/** W2 2c executable rework-decision stage (`Stage<ReworkDecideStageAsk, ReworkDecideStageResult>`). */
export const runReworkDecideStage: Stage<ReworkDecideStageAsk, ReworkDecideStageResult> = async (
  input: StageInput<ReworkDecideStageAsk>,
): Promise<StageOutput<ReworkDecideStageResult>> => {
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const priorRework = input.prior?.rework;
  const priorSupervisor = input.prior?.supervisor;

  const round = input.ask.round ?? input.prior?.impl?.round ?? 1;
  const hardCap = input.ask.hardCap ?? 6;
  const kind: ReworkSource = input.ask.kind ?? priorRework?.kind ?? 'gate';
  const note = input.ask.note ?? priorRework?.note ?? '';
  const judgeNote = input.ask.judgeNote ?? priorRework?.judgeNote ?? note;
  const baseFailCounts = input.ask.failCounts ?? priorRework?.failCounts ?? [];
  const failCounts = input.ask.currentFailCount !== undefined
    ? [...baseFailCounts, input.ask.currentFailCount]
    : [...baseFailCounts];
  const history = input.ask.history ?? priorRework?.history ?? [];
  const recordHistory = input.ask.recordHistory ?? false;
  const priorJudgedEffectiveMax = input.ask.priorJudgedEffectiveMax !== undefined
    ? input.ask.priorJudgedEffectiveMax
    : (priorSupervisor?.judgedEffectiveMax ?? null);
  const previousVerdict = input.ask.previousVerdict !== undefined
    ? input.ask.previousVerdict
    : (priorSupervisor?.lastReworkVerdict ?? priorSupervisor?.lastVerdict ?? null);
  const priorConsecutiveUnresolvedBudget = priorRework?.consecutiveUnresolvedBudget ?? 0;

  let rawDiagnosis = input.ask.diagnosis;
  let explicitDecision = input.ask.supervisorDecision;

  if (input.ask.diagnose) {
    const preAdaptive = resolveAdaptiveMaxReworkDecision(
      Math.max(0, Number.isSafeInteger(input.ask.baseMaxRework) ? input.ask.baseMaxRework : 0),
      failCounts,
      Math.max(0, Number.isSafeInteger(hardCap) ? hardCap : 0),
      input.ask.reviewFindingHistory ?? [],
    );
    const previewEffectiveMax = Math.max(preAdaptive.maxRework, priorJudgedEffectiveMax ?? 0);
    const priorHistory = recordHistory && judgeNote.trim()
      ? history
      : history.slice(0, Math.max(0, history.length - 1));
    try {
      const diagnosed = await input.ask.diagnose({
        round,
        kind,
        note: judgeNote,
        effectiveMax: previewEffectiveMax,
        priorHistory,
      });
      if (typeof diagnosed === 'string') {
        rawDiagnosis = diagnosed;
      } else if (diagnosed && typeof diagnosed === 'object') {
        explicitDecision = diagnosed;
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const fallbackResult: ReworkDecideStageResult = {
        stage: 'rework-decide',
        round: Number.isSafeInteger(round) && round >= 0 ? round : 0,
        kind,
        effectiveMax: previewEffectiveMax,
        judgedEffectiveMax: priorJudgedEffectiveMax,
        stop: true,
        budgetExit: 'blocked',
        applied: false,
        shadowed: false,
        wouldExit: null,
        verdict: null,
        reason: `diagnose callback failed: ${reason}`,
        cleanedDiagnosis: '',
        escalateTier: 'none',
        adaptive: preAdaptive,
        impossibleEvidenceReclassified: false,
        impossibleEvidenceMarkers: [],
        contractConflictDisposition: null,
        contractConflictRelaxation: null,
        consecutiveUnresolvedBudget: priorConsecutiveUnresolvedBudget,
        nextHistory: [...history],
        nextFailCounts: failCounts,
      };
      return {
        exit: 'failed',
        outcome: 'diagnose-error',
        result: fallbackResult,
        evidence: { stage: 'rework-decide', runId, round, kind, error: reason },
        patch: buildReworkDecidePatch(fallbackResult, note, judgeNote, priorSupervisor),
      };
    }
  }

  const evaluation = evaluateReworkDecision({
    round,
    baseMaxRework: input.ask.baseMaxRework,
    hardCap,
    kind,
    note,
    judgeNote,
    failCounts,
    reviewFindingHistory: input.ask.reviewFindingHistory ?? [],
    history,
    recordHistory,
    priorJudgedEffectiveMax,
    previousVerdict,
    priorConsecutiveUnresolvedBudget,
    shadowStop: input.ask.shadowStop ?? false,
    gateBaselineOnly: input.ask.gateBaselineOnly ?? false,
    unresolvedClassification: input.ask.unresolvedClassification ?? false,
    ...(rawDiagnosis !== undefined ? { rawDiagnosis } : {}),
    ...(explicitDecision !== undefined ? { explicitDecision } : {}),
  });

  return {
    exit: evaluation.exit,
    outcome: evaluation.outcome,
    result: evaluation.result,
    evidence: {
      stage: 'rework-decide',
      runId,
      round: evaluation.result.round,
      kind: evaluation.result.kind,
      effectiveMax: evaluation.result.effectiveMax,
      judgedEffectiveMax: evaluation.result.judgedEffectiveMax,
      verdict: evaluation.result.verdict,
      stop: evaluation.result.stop,
      budgetExit: evaluation.result.budgetExit,
      escalateTier: evaluation.result.escalateTier,
      adaptiveReason: evaluation.result.adaptive.reason,
      impossibleEvidenceReclassified: evaluation.result.impossibleEvidenceReclassified,
      contractConflictDisposition: evaluation.result.contractConflictDisposition,
      reason: evaluation.result.reason,
    },
    patch: buildReworkDecidePatch(evaluation.result, note, judgeNote, priorSupervisor),
  };
};
