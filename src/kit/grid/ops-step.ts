// GRID-EXECUTES-WITH-UNDO: pre-execution gate and allowed-door execution for small operating steps.
// Every operating step must use an explicitly allowed door, declare its undo before it starts,
// have its undo tried in the sim world, and never delete for good, spend money, send to a customer,
// or touch a permission.
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import { createTaExecuteHandler, type OperationalExecutor } from '../../graph-runner/ta-execute-handler.js';
import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';
import type { GridStep, WorkEnvelope } from './envelope.js';

export const ALLOWED_STEP_DOORS: ReadonlySet<string> = new Set([
  'verb-execute',
  'work-ops-action',
  'ta-execute',
]);

export interface StepExecutionResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly evidence?: Readonly<Record<string, unknown>>;
  readonly undo?: string | Readonly<Record<string, unknown>>;
  readonly error?: string;
}

export interface StepUndoResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

export type StepDoorExecutor = (step: GridStep, envelope: WorkEnvelope) => Promise<StepExecutionResult> | StepExecutionResult;
export type StepUndoExecutor = (step: GridStep, envelope: WorkEnvelope, failure: StepExecutionResult) => Promise<StepUndoResult> | StepUndoResult;

export function hasStepUndo(undo: unknown): boolean {
  if (typeof undo === 'string') return undo.trim().length > 0;
  if (undo && typeof undo === 'object' && !Array.isArray(undo)) {
    return Object.keys(undo as Record<string, unknown>).length > 0;
  }
  return false;
}

const FORBIDDEN_STEP_RULES: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  {
    label: 'deletes for good',
    pattern: /\b(?:delete[_-]?permanently|permanent[_-]?delete|delete\s+for\s+good|purge|shred|wipe|erase[_-]?forever|rm\s+-rf|drop\s+table|drop\s+database)\b/iu,
  },
  {
    label: 'spends money',
    pattern: /\b(?:spend[_-]?money|spends?\s+money|charge[_-]?card|billing\.charge|pay\.invoice|purchase|buy\.credits|transfer\.funds|stripe\.charge)\b/iu,
  },
  {
    label: 'sends to a customer',
    pattern: /\b(?:send[_-]?to[_-]?customer|customer\.send|customer\.email|customer\.notify|email\.customer|sms\.customer|notify\.customer|message\.customer|send\s+to\s+a?\s*customer)\b/iu,
  },
  {
    label: 'touches a permission',
    pattern: /\b(?:touch(?:es)?\s+a?\s*permission|permission\.(?:set|grant|revoke|change)|chmod|chown|grant[_-]?role|revoke[_-]?role|role\.assign|acl\.update|iam\.policy|sudo)\b/iu,
  },
];

/** Returns the forbidden category label if the step deletes for good, spends money, sends to a customer, or touches a permission. */
export function forbiddenStepCategory(
  step: Pick<GridStep, 'action' | 'params'>,
  envelope: Pick<WorkEnvelope, 'do' | 'ask'>,
): string | null {
  const haystack = [
    step.action,
    envelope.do,
    envelope.ask,
    step.params ? JSON.stringify(step.params) : '',
  ].join('\n');
  for (const rule of FORBIDDEN_STEP_RULES) {
    if (rule.pattern.test(haystack)) return rule.label;
  }
  return null;
}

/**
 * Checks whether an `ops-action` envelope is allowed to start.
 * Returns a refusal reason if it lacks an allowed door, lacks an undo, has not had its undo tried in sim,
 * or falls into a forbidden category; returns `null` if it may execute.
 */
export function refuseStepBeforeStart(
  envelope: WorkEnvelope,
  allowedDoors: ReadonlySet<string> = ALLOWED_STEP_DOORS,
): string | null {
  const step = envelope.step;
  if (!step) return 'refused before it starts: operating step details are missing';
  if (!allowedDoors.has(step.door)) return `refused before it starts: door ${step.door} is not an allowed door`;
  if (!hasStepUndo(step.undo)) return 'refused before it starts: step must say before it starts how it is undone';
  if (step.undoTried !== true) return 'refused before it starts: step undo was not tried in the sim world';
  const forbidden = forbiddenStepCategory(step, envelope);
  if (forbidden) return `refused before it starts: step ${forbidden}`;
  return null;
}

/**
 * Default door executor that runs an operating step through the shipped `graphs/units/verbs/execute.yaml`
 * or `graphs/work/ops-action.yaml` graph using `handler:ta-execute`.
 */
export function defaultStepDoorExecutor(options: {
  readonly stateRoot: string;
  readonly graphsDir?: string;
  readonly executors?: Readonly<Record<string, OperationalExecutor>>;
}): StepDoorExecutor {
  const graphsDir = options.graphsDir ?? defaultGraphsDir();
  const handler = options.executors ? createTaExecuteHandler({ executors: options.executors }) : undefined;
  return async (step, envelope) => {
    const graphPath = step.door === 'work-ops-action'
      ? join(graphsDir, 'work/ops-action.yaml')
      : join(graphsDir, 'units/verbs/execute.yaml');
    const state = await runGraph(graphPath, {
      quiet: true,
      routeGraphEvents: false,
      input: {
        ask: envelope.do,
        context: {
          action: step.action,
          params: step.params ?? {},
          undo: step.undo,
        },
        prior: {},
      },
      deps: {
        root: options.stateRoot,
        ...(handler ? { inProcessHandlers: { 'ta-execute': handler } } : {}),
      },
    });
    const execNode = state.nodes[0];
    let parsed: { result?: unknown; evidence?: Record<string, unknown>; undo?: string | Record<string, unknown>; error?: string } = {};
    if (typeof execNode?.output === 'string') {
      try { parsed = JSON.parse(execNode.output) as typeof parsed; } catch { /* ignore */ }
    }
    const ok = state.status === 'done';
    return {
      ok,
      result: parsed.result,
      evidence: parsed.evidence,
      undo: parsed.undo ?? step.undo,
      ...(ok ? {} : { error: execNode?.error ?? parsed.error ?? state.reason ?? `step ${step.action} failed` }),
    };
  };
}

/** Build both live doors together; undo is an action, never a shell command. */
export function defaultStepPorts(options: Parameters<typeof defaultStepDoorExecutor>[0]): { executeStep: StepDoorExecutor; undoStep: StepUndoExecutor } {
  const executeStep = defaultStepDoorExecutor(options);
  return { executeStep, undoStep: stepUndoExecutor(executeStep) };
}

export function stepUndoExecutor(executeStep: StepDoorExecutor): StepUndoExecutor {
  return async (step, envelope) => {
    const plan = step.undo;
    const spec = typeof plan === 'object' && plan !== null && !Array.isArray(plan) ? plan : undefined;
    const action = typeof spec?.action === 'string' ? spec.action : typeof plan === 'string' && /^[-\w.]+$/u.test(plan) ? plan : undefined;
    if (!action) return { ok: false, error: 'undo must name an action and structured parameters' };
    const params = spec?.params && typeof spec.params === 'object' && !Array.isArray(spec.params) ? spec.params as Record<string, unknown> : {};
    const undoEnvelope = { ...envelope, do: action, ask: action };
    const undo = { door: step.door, action, params, undo: step.undo, undoTried: true };
    const refusal = refuseStepBeforeStart({ ...undoEnvelope, step: undo });
    if (refusal) return { ok: false, error: refusal };
    return executeStep(undo, undoEnvelope);
  };
}
