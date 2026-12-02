import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  runHarnessPlanRfc,
  type HarnessPlanRfcDeps,
  type HarnessPlanRfcResult,
} from '../../harness/harness-plan-rfc.js';
import type { Stage, StageExit, StageInput, StageOutput } from './envelope.js';

export interface GoalPlanStagePolicy {
  readonly version: number;
  readonly maxOpenQuestionsForDone: number;
  readonly minMarkdownChars: number;
}

export interface PlanStageAsk {
  readonly goal: string;
  readonly dryRun?: boolean;
  readonly allowOpenQuestions?: boolean;
}

export interface PlanStageResult {
  readonly stage: 'plan';
  readonly goal: string;
  readonly rfc: HarnessPlanRfcResult | null;
  readonly reason: string;
}

export interface PlanStageDeps {
  readonly planRfc?: (
    goal: string,
    options?: { dryRun?: boolean },
    deps?: HarnessPlanRfcDeps,
  ) => Promise<HarnessPlanRfcResult>;
  readonly rfcDeps?: HarnessPlanRfcDeps;
  readonly policy?: GoalPlanStagePolicy;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/goal-plan-stage.yaml',
);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseGoalPlanStagePolicy(raw: unknown): GoalPlanStagePolicy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number'
    || !Number.isInteger(doc.version)
    || doc.version <= 0
    || typeof doc.max_open_questions_for_done !== 'number'
    || !Number.isInteger(doc.max_open_questions_for_done)
    || doc.max_open_questions_for_done < 0
    || typeof doc.min_markdown_chars !== 'number'
    || !Number.isInteger(doc.min_markdown_chars)
    || doc.min_markdown_chars <= 0
  ) {
    throw new Error('goal-plan-stage policy invalid');
  }
  return Object.freeze({
    version: doc.version,
    maxOpenQuestionsForDone: doc.max_open_questions_for_done,
    minMarkdownChars: doc.min_markdown_chars,
  });
}

let cachedPolicy: GoalPlanStagePolicy | undefined;

export function loadGoalPlanStagePolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): GoalPlanStagePolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseGoalPlanStagePolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

function classifyPlanFailure(error: unknown): { readonly exit: StageExit; readonly outcome: string; readonly reason: string } {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('RFC 파일이 이미 있습니다')) {
    return { exit: 'needs-human', outcome: 'rfc-collision', reason: message };
  }
  if (message.includes('하니스 자식은 plan RFC를 저작할 수 없습니다')) {
    return { exit: 'needs-human', outcome: 'harness-child-blocked', reason: message };
  }
  return { exit: 'failed', outcome: 'failed', reason: message };
}

/** W1 1b plan stage: turns the observation-only plan link into an executable Stage<PlanStageAsk, PlanStageResult>. */
export async function runPlanStage(
  input: StageInput<PlanStageAsk>,
  deps: PlanStageDeps = {},
): Promise<StageOutput<PlanStageResult>> {
  const policy = deps.policy ?? loadGoalPlanStagePolicy();
  const goal = typeof input.ask?.goal === 'string' ? input.ask.goal.trim() : '';
  const runId = input.context?.identity?.runId ?? 'unknown-run';

  if (!goal) {
    return {
      exit: 'failed',
      outcome: 'invalid-goal',
      result: { stage: 'plan', goal: '', rfc: null, reason: 'goal is empty' },
      evidence: { stage: 'plan', runId, executed: false, reason: 'empty-goal' },
      patch: [],
    };
  }

  const invoker = deps.planRfc ?? runHarnessPlanRfc;
  let rfc: HarnessPlanRfcResult;
  try {
    rfc = await invoker(goal, { dryRun: input.ask.dryRun === true }, deps.rfcDeps);
  } catch (error) {
    const classified = classifyPlanFailure(error);
    return {
      exit: classified.exit,
      outcome: classified.outcome,
      result: { stage: 'plan', goal, rfc: null, reason: classified.reason },
      evidence: { stage: 'plan', runId, executed: true, error: classified.reason },
      patch: [],
    };
  }

  const markdownLen = rfc.markdown.trim().length;
  if (markdownLen < policy.minMarkdownChars) {
    return {
      exit: 'rework',
      outcome: 'rework',
      result: { stage: 'plan', goal, rfc, reason: 'authored RFC markdown shorter than minimum threshold' },
      evidence: {
        stage: 'plan',
        runId,
        executed: true,
        rfcPath: rfc.path,
        markdownChars: markdownLen,
        dryRun: rfc.dryRun,
      },
      patch: [],
    };
  }

  const openQuestionCount = rfc.openQuestions.length;
  if (openQuestionCount > policy.maxOpenQuestionsForDone && input.ask.allowOpenQuestions !== true) {
    return {
      exit: 'needs-human',
      outcome: 'needs-human',
      result: { stage: 'plan', goal, rfc, reason: 'authored RFC contains unresolved open questions' },
      evidence: {
        stage: 'plan',
        runId,
        executed: true,
        rfcPath: rfc.path,
        markdownChars: markdownLen,
        openQuestionCount,
        openQuestions: [...rfc.openQuestions],
        dryRun: rfc.dryRun,
      },
      patch: [],
    };
  }

  return {
    exit: 'done',
    outcome: 'done',
    result: { stage: 'plan', goal, rfc, reason: 'plan RFC authored and verified' },
    evidence: {
      stage: 'plan',
      runId,
      executed: true,
      rfcPath: rfc.path,
      markdownChars: markdownLen,
      openQuestionCount,
      dryRun: rfc.dryRun,
    },
    patch: [],
  };
}

/** Factory returning a Stage<PlanStageAsk, PlanStageResult> bound to explicit plan dependencies. */
export function createPlanStage(deps: PlanStageDeps = {}): Stage<PlanStageAsk, PlanStageResult> {
  return (input) => runPlanStage(input, deps);
}
