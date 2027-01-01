// GRID-EXECUTES-WITH-UNDO: pre-execution gate and allowed-door execution for small operating steps.
// Every operating step must use an explicitly allowed door, declare its undo before it starts,
// have its undo tried in the sim world, and never delete for good, spend money, send to a customer,
// or touch a permission.
import { join } from 'node:path';
import { hasOperatingUndoRecord, writeOperatingUndoRecord } from '../undo-records/operating.js';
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
  /** The effect may have happened; a human must inspect before any compensating action. */
  readonly uncertain?: boolean;
}

export interface StepUndoResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

export type StepDoorExecutor = (step: GridStep, envelope: WorkEnvelope) => Promise<StepExecutionResult> | StepExecutionResult;
export type StepUndoExecutor = (step: GridStep, envelope: WorkEnvelope, failure: StepExecutionResult) => Promise<StepUndoResult> | StepUndoResult;

export function hasStepUndo(undo: unknown): undo is string | Readonly<Record<string, unknown>> {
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
  stateRoot?: string,
  requireRecord = true,
): string | null {
  const step = envelope.step;
  if (!step) return 'refused before it starts: operating step details are missing';
  if (!allowedDoors.has(step.door)) return `refused before it starts: door ${step.door} is not an allowed door`;
  if (!hasStepUndo(step.undo)) return 'refused before it starts: step must say before it starts how it is undone';
  if (stateRoot && requireRecord) {
    try {
      if (!hasOperatingUndoRecord(stateRoot, { ...step, undo: step.undo! })) return 'refused before it starts: no sealed sim record proves this step and undo restored state';
    } catch (error) {
      return `refused before it starts: sealed sim undo record is unreadable (${error instanceof Error ? error.message : String(error)})`;
    }
  } else if (step.undoTried !== true) {
    // Keep this helper useful when a custom undo port or pre-captain caller checks undoTried directly.
    return 'refused before it starts: step undo was not tried in the sim world';
  }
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
  readonly dryRun?: boolean;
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
          dryRun: options.dryRun === true,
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
    const ok = state.status === 'done' && state.path.at(-1) === 'done';
    return {
      ok,
      result: parsed.result,
      evidence: parsed.evidence,
      undo: parsed.undo ?? step.undo,
      ...(state.path.at(-1) === 'needs-human' ? { uncertain: true } : {}),
      ...(ok ? {} : { error: execNode?.error ?? parsed.error ?? state.reason ?? `step ${step.action} failed` }),
    };
  };
}

/** Build both live doors together; undo is an action, never a shell command. */
export function defaultStepPorts(options: Parameters<typeof defaultStepDoorExecutor>[0]): { executeStep: StepDoorExecutor; undoStep: StepUndoExecutor } {
  const executeStep = defaultStepDoorExecutor(options);
  return { executeStep, undoStep: stepUndoExecutor(executeStep) };
}

export function resolveStepUndo(step: GridStep): { action: string; params: Readonly<Record<string, unknown>>; door: string } | undefined {
  const plan = step.undo;
  const spec = typeof plan === 'object' && plan !== null && !Array.isArray(plan) ? plan as Record<string, unknown> : undefined;
  // Historical trigger plans name the inverse without repeating the target; only these
  // exact descriptions are interpreted, and the target comes from the forward step.
  if (typeof plan === 'string' && typeof step.params?.graphId === 'string' && Object.keys(step.params).length === 1) {
    const text = plan.trim().toLowerCase();
    const inverse = step.action === 'trigger.revive' && (text === 'retire trigger' || text === 'trigger.retire') ? 'trigger.retire'
      : step.action === 'trigger.retire' && (text === 'revive trigger' || text === 'trigger.revive') ? 'trigger.revive' : undefined;
    if (inverse) return { action: inverse, params: { graphId: step.params.graphId }, door: step.door };
  }
  const action = typeof spec?.action === 'string' ? spec.action : typeof plan === 'string' && /^[-\w.]+$/u.test(plan) ? plan : undefined;
  if (!action) return undefined;
  const params = spec?.params && typeof spec.params === 'object' && !Array.isArray(spec.params) ? spec.params as Record<string, unknown> : {};
  return { action, params, door: typeof spec?.door === 'string' ? spec.door : step.door };
}

export function stepUndoExecutor(executeStep: StepDoorExecutor): StepUndoExecutor {
  return async (step, envelope) => {
    const resolved = resolveStepUndo(step);
    if (!resolved) return { ok: false, error: 'undo must name an action and structured parameters' };
    const { action, params, door } = resolved;
    const undoEnvelope = { ...envelope, do: action, ask: action };
    const undo = { door, action, params, undo: step.undo, undoTried: true };
    // Undo admission applies the same door/category safety rules, but its rehearsal record is for the failed step.
    const refusal = refuseStepBeforeStart({ ...undoEnvelope, step: undo });
    if (refusal) return { ok: false, error: refusal };
    return executeStep(undo, undoEnvelope);
  };
}

/**
 * Rehearse an operating step's undo through the real undo door and seal an operating undo record
 * only when the undo restores state (`ok: true`).
 */
export async function rehearseOperatingStep(
  stateRoot: string,
  envelope: WorkEnvelope,
  options: {
    readonly scene: string;
    readonly now?: () => number;
    readonly allowedDoors?: ReadonlySet<string>;
    readonly executeStep?: StepDoorExecutor;
    readonly undoStep?: StepUndoExecutor;
  },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const step = envelope.step;
  if (!step) return { ok: false, reason: 'operating step details are missing' };
  const refusal = refuseStepBeforeStart(
    { ...envelope, step: { ...step, undoTried: true } },
    options.allowedDoors ?? ALLOWED_STEP_DOORS,
  );
  if (refusal) return { ok: false, reason: refusal };
  if (!options.undoStep && !options.executeStep) return { ok: false, reason: 'an isolated rehearsal executor is required' };
  const undoStep = options.undoStep ?? stepUndoExecutor(options.executeStep!);
  let undoRes: StepUndoResult;
  try {
    undoRes = await undoStep(step, envelope, { ok: false, error: 'rehearsal' });
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  if (!undoRes.ok) {
    return { ok: false, reason: undoRes.error ?? 'rehearsal undo failed' };
  }
  writeOperatingUndoRecord(stateRoot, {
    kind: 'operating-step-undo',
    door: step.door,
    action: step.action,
    params: step.params ?? {},
    undo: step.undo!,
    restored: true,
    scene: options.scene,
    at: new Date((options.now ?? Date.now)()).toISOString(),
  });
  return { ok: true };
}

/**
 * Rehearse `ops-action` steps in a chunk that claim `undoTried: true` and lack a sealed operating undo record yet.
 * Failures leave no sealed record so `captainHere` refuses the step with an explicit reason.
 */
export async function rehearseChunkOperatingSteps(
  stateRoot: string,
  envelopes: readonly WorkEnvelope[],
  options: {
    readonly scene?: string;
    readonly now?: () => number;
    readonly allowedDoors?: ReadonlySet<string>;
    readonly executeStep?: StepDoorExecutor;
    readonly undoStep?: StepUndoExecutor;
  } = {},
): Promise<void> {
  for (const envelope of envelopes) {
    if (envelope.gives !== 'ops-action' || !envelope.step || envelope.step.undoTried !== true) continue;
    if (!hasStepUndo(envelope.step.undo)) continue;
    let recorded = false;
    try {
      recorded = hasOperatingUndoRecord(stateRoot, { ...envelope.step, undo: envelope.step.undo });
    } catch {
      continue;
    }
    if (recorded) continue;
    await rehearseOperatingStep(stateRoot, envelope, {
      scene: options.scene ?? 'fleet-union-captain',
      now: options.now,
      allowedDoors: options.allowedDoors,
      executeStep: options.executeStep,
      undoStep: options.undoStep,
    });
  }
}
