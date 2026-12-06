import type { GraphEvent } from './graph-events.js';
import type { HandlerMemoryRequest } from './graph-memory-port.js';
import { kitMailRouteHandler } from './kit-mail-route-handler.js';
import { kitHostPickHandler } from './kit-host-pick-handler.js';
import { kitReapSimulationHandler } from './kit-reap-simulation-handler.js';
import { kitTriggerLockSimulationHandler, kitSecretLeaseSimulationHandler } from './kit-lock-lease-simulation-handler.js';
import type { GraphSupervisorObservationInput } from './graph-progress-observation.js';
import type { KgsPackNodeContext } from './kgs-pack-binding.js';
import type { GraphNodeProgress } from './node-progress.js';
import { taRememberHandler } from './ta-remember-handler.js';
import { taExecuteHandler } from './ta-execute-handler.js';
import { taDecideHandler, taMakeHandler } from './ta-decide-make-handlers.js';
import { classifyFailureHandler } from './classify-failure-handler.js';
import { organAggregateHandler } from '../kit/elan-organ/aggregate.js';
import { runRecoverHandler } from './run-recover-handler.js';
import { mapReduceDecideHandler, mapReduceMapHandler } from './map-reduce-handlers.js';
import { bodyHandler } from './body-handler.js';
import { verbOnHandTabHandler } from './verb-on-hand-tab.js';

/** A run-scoped registry keeps in-process graph effects out of YAML and shell recipes. */
export interface InProcessHandlerContext {
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
  /** Authenticated owner supplied by the execution host, never copied from graph input. */
  readonly verifiedOwnerId?: string;
  /** Node-scoped resolved secret values; never copied into graph input or ledger output. */
  readonly secrets?: Readonly<Record<string, string>>;
  /** Contract identifiers lowered from graph-v2 node requires. */
  readonly requires?: `${string}.${string}@${number}`;
  readonly input: unknown;
  /** Original run input retained when `input` is narrowed to a capability request. */
  readonly graphInput?: unknown;
  /** Optional node-scoped payload used by dynamically appended repair steps. */
  readonly nodeInput?: unknown;
  readonly outputs: Readonly<Record<string, unknown>>;
  /** Runner-owned snapshot for a declared supervisor node; graph input cannot set this field. */
  readonly graphObservation?: GraphSupervisorObservationInput;
  /** Derived from this authenticated run's ledger, never from graph/model input. */
  readonly graphCorrection?: Readonly<{
    correctionCount: number;
    maxCorrections: number;
    totalVisits: number;
    maxTotalVisits: number;
    remainingSteps: number;
    nodeVisits: Readonly<Record<string, number>>;
    priorFailedEventIds: readonly string[];
    inputSha256: string;
    requiresVisitorWrite: boolean;
    nowMs: number;
    deadlineAtMs: number;
    catalogSnapshotDigest: string;
  }>;
  /** Re-read the committed supervisor receipt before and after a retirement effect. */
  readonly readGraphRetirement?: () => Readonly<{
    ownerId: string;
    receipt: Readonly<Record<string, unknown>>;
    sha256: string;
    inputSha256: string;
    outputSha256: string;
  }> | undefined;
  /** Providers may stop work when a contract execution deadline is reached. */
  readonly signal?: AbortSignal;
  /** A code node may publish only the event kinds declared in its YAML `emits` allowlist. */
  readonly emitEvent?: (type: string, data?: Readonly<Record<string, unknown>>) => Promise<GraphEvent>;
  /** Runner-owned `node-progress` ledger event for this node (no `emits` declaration needed); never fails the node. */
  readonly reportProgress?: (progress: GraphNodeProgress) => Promise<void>;
  /** GRAPH-KGS-PACK-RUNNER-BINDING-FU: allowed/fresh KGS pack cards and selection/exclusion provenance for this node. */
  readonly kgsPacks?: KgsPackNodeContext;
}

export interface InProcessHandlerResult {
  readonly ok: boolean;
  /** Named edge outcome from the graph's declared map. */
  readonly outcome: string;
  /** Data passed to downstream `result.*` references; evidence remains audit metadata. */
  readonly result?: unknown;
  readonly evidence?: Readonly<Record<string, unknown>>;
  /** Execute-unit compensation plan. Only declared `undo` outputs reach the run ledger. */
  readonly undo?: unknown;
  /** Remember-unit 3-layer memory request applied by the runner through GRAPH-MEMORY-SCOPES. */
  readonly memory?: HandlerMemoryRequest;
  readonly error?: string;
  /** USD this node spent (a provider call inside the handler) — metered against the run's budgetUsd like a command node's
   *  stdout `costUsd` (ELAN-V5 S6.a). Absent = the node is listed as unmeasured, never counted as $0. `evidence.costUsd` is read
   *  the same way when the field is absent (handlers that already audit their spend there). */
  readonly costUsd?: number;
}

export type InProcessHandler = (context: InProcessHandlerContext) =>
  InProcessHandlerResult | Promise<InProcessHandlerResult>;

export type InProcessHandlerRegistry = Readonly<Record<string, InProcessHandler>>;

/**
 * SI-HANDLER-ERROR-CLASSIFY (G2): separates graph-engine faults (handler throw,
 * unregistered handler, max_visits / budget exhaustion, ledger write failure)
 * from normal task-level failures so pilot cutover gates count engine faults cleanly.
 */
export type HandlerErrorFaultClass = 'engine' | 'task';

export type EngineFaultCode =
  | 'handler-throw'
  | 'unregistered-handler'
  | 'max-visits-exceeded'
  | 'ledger-write-failed';

export type TaskFaultCode = 'handler-failed';

export type HandlerErrorCode = EngineFaultCode | TaskFaultCode;

export interface HandlerErrorClassification {
  readonly fault: HandlerErrorFaultClass;
  readonly code: HandlerErrorCode;
  readonly reason: string;
  readonly nodeId?: string;
  readonly handler?: string;
}

export class InProcessHandlerEngineError extends Error {
  readonly fault: 'engine' = 'engine';
  readonly code: EngineFaultCode;
  readonly nodeId?: string;
  readonly handler?: string;

  constructor(
    code: EngineFaultCode,
    message: string,
    meta?: { readonly nodeId?: string; readonly handler?: string; readonly cause?: unknown },
  ) {
    super(message, meta?.cause !== undefined ? { cause: meta.cause } : undefined);
    this.name = 'InProcessHandlerEngineError';
    this.code = code;
    this.nodeId = meta?.nodeId;
    this.handler = meta?.handler;
  }
}

const LEDGER_FS_ERRNOS = new Set(['EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'EIO', 'EBUSY', 'ENOENT']);

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isLedgerWriteError(error: unknown, message: string): boolean {
  if (/\b(?:graph run write lock|persistGraphRun|persistOwnedRun|graph loop budget ledger|graph extension ledger|ledger write|write\.lock)\b/i.test(message)) {
    return true;
  }
  const errno = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined;
  if (typeof errno === 'string' && LEDGER_FS_ERRNOS.has(errno) && /(?:graph-runs|\.tmp\b|write\.lock|ledger)/i.test(message)) {
    return true;
  }
  return false;
}

export interface ClassifyInProcessHandlerErrorInput {
  readonly error?: unknown;
  readonly result?: InProcessHandlerResult;
  readonly graphStatus?: string;
  readonly nodeId?: string;
  readonly handler?: string;
}

/**
 * Classify a handler execution failure into `'engine'` (throw, unregistered handler,
 * max_visits exhaustion, ledger write failure) vs `'task'` (structured non-ok handler result).
 * Returns `undefined` when the handler succeeded (`result.ok === true`) with no engine error.
 */
export function classifyInProcessHandlerError(
  input: ClassifyInProcessHandlerErrorInput,
): HandlerErrorClassification | undefined {
  const baseMeta = {
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    ...(input.handler ? { handler: input.handler } : {}),
  };

  if (input.error instanceof InProcessHandlerEngineError) {
    return {
      fault: 'engine',
      code: input.error.code,
      reason: input.error.message,
      ...(input.error.nodeId ?? input.nodeId ? { nodeId: input.error.nodeId ?? input.nodeId } : {}),
      ...(input.error.handler ?? input.handler ? { handler: input.error.handler ?? input.handler } : {}),
    };
  }

  if (input.graphStatus === 'budget-exceeded') {
    return {
      fault: 'engine',
      code: 'max-visits-exceeded',
      reason: 'graph node exceeded max_visits or step budget',
      ...baseMeta,
    };
  }

  if (input.error !== undefined) {
    const message = errorMessage(input.error);
    if (/^(?:unknown in-process handler for |invalid in-process handler recipe:)/i.test(message)) {
      return { fault: 'engine', code: 'unregistered-handler', reason: message, ...baseMeta };
    }
    if (/\b(?:max_visits|maxVisits|budget-exceeded|visit limit reached)\b/i.test(message)) {
      return { fault: 'engine', code: 'max-visits-exceeded', reason: message, ...baseMeta };
    }
    if (isLedgerWriteError(input.error, message)) {
      return { fault: 'engine', code: 'ledger-write-failed', reason: message, ...baseMeta };
    }
    return { fault: 'engine', code: 'handler-throw', reason: message, ...baseMeta };
  }

  if (input.result !== undefined) {
    if (input.result.ok) return undefined;
    if (input.result.outcome === '__threw__') {
      const reason = input.result.error ?? 'in-process handler threw an uncaught error';
      return { fault: 'engine', code: 'handler-throw', reason, ...baseMeta };
    }
    return {
      fault: 'task',
      code: 'handler-failed',
      reason: input.result.error ?? `handler returned non-ok outcome: ${input.result.outcome}`,
      ...baseMeta,
    };
  }

  return undefined;
}

export function isEngineFault(classification: HandlerErrorClassification | undefined): boolean {
  return classification?.fault === 'engine';
}

export async function invokeInProcessHandler(
  handler: InProcessHandler,
  context: InProcessHandlerContext,
  handlerName?: string,
): Promise<{ readonly result: InProcessHandlerResult; readonly classification?: HandlerErrorClassification }> {
  try {
    const result = await handler(context);
    const classification = classifyInProcessHandlerError({
      result,
      nodeId: context.nodeId,
      handler: handlerName,
    });
    return classification ? { result, classification } : { result };
  } catch (error) {
    const classification = classifyInProcessHandlerError({
      error,
      nodeId: context.nodeId,
      handler: handlerName,
    })!;
    return {
      result: {
        ok: false,
        outcome: '__threw__',
        error: classification.reason,
      },
      classification,
    };
  }
}

export interface SiPilotRunSummary {
  readonly runId: string;
  readonly ok: boolean;
  readonly classification?: HandlerErrorClassification;
}

export interface SiPilotGateVerdict {
  readonly ready: boolean;
  readonly totalRuns: number;
  readonly engineFaults: number;
  readonly taskFaults: number;
  readonly requiredRuns: number;
  readonly engineFaultRunIds: readonly string[];
  readonly reason: string;
}

/**
 * Pilot cutover criterion for graph-driven self-implement (`SI-ENGINE-DEFAULT-GRAPH`):
 * requires at least `requiredRuns` pilot runs with zero `'engine'` faults.
 * Task-level failures (`fault === 'task'`) do not block engine cutover.
 */
export function evaluateSiPilotGate(
  runs: readonly SiPilotRunSummary[],
  requiredRuns = 10, // 출처: 0.4.12 SI-ENGINE-DEFAULT-GRAPH pilot criterion (파일럿 >=10 · 엔진 탓 0)
): SiPilotGateVerdict {
  const engineFaultRunIds = runs
    .filter((run) => run.classification?.fault === 'engine')
    .map((run) => run.runId);
  const taskFaults = runs.filter((run) => run.classification?.fault === 'task').length;
  const totalRuns = runs.length;
  const engineFaults = engineFaultRunIds.length;
  const ready = totalRuns >= requiredRuns && engineFaults === 0;
  const reason = engineFaults > 0
    ? `pilot blocked by ${engineFaults} engine fault(s): ${engineFaultRunIds.join(', ')}`
    : totalRuns < requiredRuns
      ? `pilot needs ${requiredRuns} runs (observed ${totalRuns})`
      : `pilot passed (${totalRuns}/${requiredRuns} runs, 0 engine faults, ${taskFaults} task fault(s))`;
  return {
    ready,
    totalRuns,
    engineFaults,
    taskFaults,
    requiredRuns,
    engineFaultRunIds,
    reason,
  };
}

/** Production in-process handlers registered by default when a run does not pass an explicit registry override. */
export function defaultProductionInProcessHandlers(): InProcessHandlerRegistry {
  return {
    'ta-execute': taExecuteHandler,
    'ta-remember': taRememberHandler,
    'ta-decide': taDecideHandler,
    'ta-make': taMakeHandler,
    'classify-failure': classifyFailureHandler,
    // ELAN-ORGAN-AGGREGATE — graphs/units/aggregate.yaml (the organ captain's merge ⊕ consistency checks)
    'organ-aggregate': organAggregateHandler,
    'run-recover-decide': runRecoverHandler,
    // MAP-REDUCE@1 — graphs/units/map-reduce.yaml (SUBAGENT-SCALE-OUT core: split → fan-out → fan-in → reduce → decide)
    'map-reduce-map': mapReduceMapHandler,
    'map-reduce-decide': mapReduceDecideHandler,
    // HETERO-M2-BODY-HANDLER — a node picks its body (codex · claude · agy · claude-acp · child-harness · elanous) through one door
    body: bodyHandler,
    'verb-on-hand-tab': verbOnHandTabHandler,
  };
}

function inProcessHandlerName(recipe: string): string | undefined {
  if (!recipe.startsWith('handler:')) return undefined;
  const name = recipe.slice('handler:'.length);
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new InProcessHandlerEngineError(
      'unregistered-handler',
      `invalid in-process handler recipe: ${recipe}`,
      { handler: name },
    );
  }
  return name;
}

export function requireInProcessHandler(recipe: string, nodeId: string,
  registry: InProcessHandlerRegistry | undefined): InProcessHandler | undefined {
  const name = inProcessHandlerName(recipe);
  if (name === undefined) return undefined;
  const builtin: InProcessHandlerRegistry = {
    'kit-mail-route': kitMailRouteHandler,
    'kit-host-pick': kitHostPickHandler,
    'kit-reap-simulation': kitReapSimulationHandler,
    'kit-trigger-lock-simulation': kitTriggerLockSimulationHandler,
    'kit-secret-lease-simulation': kitSecretLeaseSimulationHandler,
  };
  const defaults = registry === undefined ? defaultProductionInProcessHandlers() : undefined;
  const handler = registry && Object.hasOwn(registry, name)
    ? registry[name]
    : Object.hasOwn(builtin, name)
      ? builtin[name]
      : defaults && Object.hasOwn(defaults, name)
        ? defaults[name]
        : undefined;
  if (typeof handler !== 'function') {
    throw new InProcessHandlerEngineError(
      'unregistered-handler',
      `unknown in-process handler for ${nodeId}: ${name}`,
      { nodeId, handler: name },
    );
  }
  return handler;
}
