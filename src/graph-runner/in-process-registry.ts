import { classifyInProcessHandlerError, InProcessHandlerEngineError, type HandlerErrorClassification } from './in-process-handler-faults.js';
import type { GraphEvent } from './graph-events.js';
import type { HandlerMemoryRequest, PortMemoryRow } from './graph-memory-port.js';
import { kitMailRouteHandler } from './kit-mail-route-handler.js';
import { kitHostPickHandler } from './kit-host-pick-handler.js';
import { kitReapSimulationHandler } from './kit-reap-simulation-handler.js';
import { kitTriggerLockSimulationHandler, kitSecretLeaseSimulationHandler } from './kit-lock-lease-simulation-handler.js';
import type { GraphSupervisorObservationInput } from './graph-progress-observation.js';
import type { KgsPackNodeContext } from './kgs-pack-binding.js';
import type { GraphNodeProgress } from './node-progress.js';
import { createLearnKnowhowNodeHandler } from '../loop-agent/v3/learn-knowhow-node.js';
import { taRememberHandler } from './ta-remember-handler.js';
import { taExecuteHandler } from './ta-execute-handler.js';
import { taDecideHandler, taMakeHandler } from './ta-decide-make-handlers.js';
import { classifyFailureHandler } from './classify-failure-handler.js';
import { organAggregateHandler } from '../kit/elan-organ/aggregate.js';
import { organUnitHandler } from './runner/organ-unit.js';
import { elanUnitHandler } from './runner/elan-unit.js';
import { swarmReduceHandler } from './runner/swarm-reduce.js';
import { organHtmlReportHandler } from '../kit/elan-organ/html-report.js';
import { runRecoverHandler } from './run-recover-handler.js';
import { mapReduceDecideHandler, mapReduceMapHandler } from './map-reduce-handlers.js';
import { bodyHandler } from './body-handler.js';
import { unboundReady } from '../kit/spot-ready/index.js';
import { unboundHandover } from '../kit/handover/index.js';
import { releasePublishedHandler } from './release-published-handler.js';
import { guestBookKeep } from '../exec-requests/guest-book.js';
import { guestTranslationKeep } from '../exec-requests/guest-translation.js';
import { guestWordsCheck } from '../exec-requests/guest-words.js';
import { guestToastWrite } from '../exec-requests/guest-toast.js';
import { guestPostersWrite } from '../exec-requests/guest-posters.js';
import { guestDrawingKeep } from '../exec-requests/guest-drawing.js';
import { unboundQuality } from '../kit/quality/index.js';
import { verbOnHandTabHandler } from './verb-on-hand-tab.js';
import { motionProvenanceVerifyHandler, motionProvenanceWriteHandler } from '../ad-pipeline/provenance.js';

/** A run-scoped registry keeps in-process graph effects out of YAML and shell recipes. */
export interface InProcessHandlerContext {
  /** Runner-selected instance. Never take an operational state root from graph input. */
  readonly stateRoot?: string;
  /** Persist the recovery instructions before issuing an irreversible or uncertain command. */
  readonly beforeEffect?: (recovery: EffectRecovery) => void;
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
  /** Set by the runner: this graph and every graph that called it are ours (shipped-graph.ts). Absent = not known, so not ours. */
  readonly ourRun?: boolean;
  /** Host-owned artifact location, never taken from the input envelope. */
  readonly artifactDir?: string;
  /** Authenticated owner supplied by the execution host, never copied from graph input. */
  readonly verifiedOwnerId?: string;
  /** Project folder selected by the trusted app-build host, never by graph or model input. */
  readonly planningDocumentFolder?: string;
  /** Node-scoped resolved secret values; never copied into graph input or ledger output. */
  readonly secrets?: Readonly<Record<string, string>>;
  /** Contract identifiers lowered from graph-v2 node requires. */
  readonly requires?: `${string}.${string}@${number}`;
  readonly memory?: readonly PortMemoryRow[];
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
  /** Trusted host question surface for this graph invocation; never taken from graph input. */
  readonly askPlanningQuestion?: (request: import('../ask-user-question/types.js').AskUserQuestionRequest, signal?: AbortSignal) => Promise<import('../ask-user-question/types.js').AskUserQuestionResult>;
  /** Providers may stop work when a contract execution deadline is reached. */
  readonly signal?: AbortSignal;
  /** A code node may publish only the event kinds declared in its YAML `emits` allowlist. */
  readonly emitEvent?: (type: string, data?: Readonly<Record<string, unknown>>) => Promise<GraphEvent>;
  /** Runner-owned `node-progress` ledger event for this node (no `emits` declaration needed); never fails the node. */
  readonly reportProgress?: (progress: GraphNodeProgress) => Promise<void>;
  /** GRAPH-KGS-PACK-RUNNER-BINDING-FU: allowed/fresh KGS pack cards and selection/exclusion provenance for this node. */
  readonly kgsPacks?: KgsPackNodeContext;
}

export interface EffectRecovery {
  readonly result: unknown;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly undo: unknown;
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

export {
  classifyInProcessHandlerError,
  InProcessHandlerEngineError,
  isEngineFault,
  type ClassifyInProcessHandlerErrorInput,
  type EngineFaultCode,
  type HandlerErrorClassification,
  type HandlerErrorCode,
  type HandlerErrorFaultClass,
  type TaskFaultCode,
} from './in-process-handler-faults.js';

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
  // Keep the union implementation off the desktop import graph. The graph runner
  // loads it only when a union node is actually executed.
  const unionUnitHandler: InProcessHandler = async context => {
    const module = require(['.', 'runner', 'union-unit.js'].join('/')) as typeof import('./runner/union-unit.js');
    return module.unionUnitHandler(context);
  };
  return {
    'ta-execute': taExecuteHandler,
    'ta-remember': taRememberHandler,
    'learn-knowhow': createLearnKnowhowNodeHandler(),
    'ta-decide': taDecideHandler,
    'ta-make': taMakeHandler,
    'classify-failure': classifyFailureHandler,
    'rail-canary': async ctx => (await import('../worker/rail-canary-nodes.js')).liveRailCanaryNode(ctx),
    'spot-watch': async ctx => (await import('../res-graphs/spot-workers.js')).spotWatchStep('watch')(ctx),
    'spot-watch-verify': async ctx => (await import('../res-graphs/spot-workers.js')).spotWatchStep('watch-verify')(ctx),
    'spot-end-orders': async ctx => {
      const mod = await import('../res-graphs/spot-workers.js');
      const out = await mod.runSpotNode('spot-end-orders', mod.liveDeps({ input: (ctx.graphInput ?? ctx.input) as { vars?: { stateRoot?: string; seatState?: string } } }));
      return { ok: out.outcome !== 'error' && out.outcome !== 'fail', outcome: String(out.outcome), result: out };
    },
    // ELAN-ORGAN-AGGREGATE — graphs/units/aggregate.yaml (the organ captain's merge ⊕ consistency checks)
    'organ-aggregate': organAggregateHandler,
    // WEAVE-ORGAN-NODE — a weave node `call: organ:<id>@^1` (runner/organ-unit.ts · the live organ driver over boundary units)
    'organ-unit': organUnitHandler,
    // WEAVE-ELAN-NODE — a weave node `call: elan:<template>@^1` (runner/elan-unit.ts · one task Elan through the template door)
    'elan-unit': elanUnitHandler,
    'union-unit': unionUnitHandler,
    // WEAVE-SWARM-MAP — the reduce after a swarm map (graphs/units/swarm-reduce.yaml · presets in graphs/policies/swarm-reduce.yaml)
    'swarm-reduce': swarmReduceHandler,
    'run-recover-decide': runRecoverHandler,
    // MAP-REDUCE@1 — graphs/units/map-reduce.yaml (SUBAGENT-SCALE-OUT core: split → fan-out → fan-in → reduce → decide)
    'map-reduce-map': mapReduceMapHandler,
    'map-reduce-decide': mapReduceDecideHandler,
    // SPOT-READY@1 — graphs/units/spot-ready.yaml. A graph that takes machines in brings its own ports; without them it says «later»
    ...unboundReady,
    // HANDOVER@1 — graphs/units/handover.yaml. A graph with bodies brings its own ports (kit/handover handoverHandlers); without them it waits and says so
    ...unboundHandover,
    // QUALITY@1 — graphs/units/quality.yaml. A graph that builds code brings its own ports (kit/quality qualityHandlers); without them every step says it is not measured
    ...unboundQuality,
    // HETERO-M2-BODY-HANDLER — a node picks its body (codex · claude · agy · claude-acp · child-harness · elanous) through one door
    body: bodyHandler,
    // graphs/home/guest-book.yaml — one line of a guest, kept only after it was read
    'guest-book-keep': guestBookKeep,
    'guest-words-check': guestWordsCheck,
    // graphs/home/guest-drawing.yaml — a picture as plain shapes, kept as a file
    'guest-drawing-keep': guestDrawingKeep,
    // graphs/home/guest-translation.yaml — one sentence in two languages
    'guest-translation-keep': guestTranslationKeep,
    // graphs/home/guest-toast.yaml — many members write one toast. Whoever runs a request brings the model (guestToastHandlers); without one it says so
    'guest-toast-write': guestToastWrite(),
    // graphs/home/guest-posters.yaml — ten posters of one wish; the model comes in the same way
    'guest-posters-write': guestPostersWrite(),
    'verb-on-hand-tab': verbOnHandTabHandler,
    'motion-provenance-write': motionProvenanceWriteHandler,
    'motion-provenance-verify': motionProvenanceVerifyHandler,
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
    'release-published': releasePublishedHandler,
    'kit-mail-route': kitMailRouteHandler,
    'kit-host-pick': kitHostPickHandler,
    'kit-reap-simulation': kitReapSimulationHandler,
    'kit-trigger-lock-simulation': kitTriggerLockSimulationHandler,
    'kit-secret-lease-simulation': kitSecretLeaseSimulationHandler,
    // ORGAN-HTML-REPORT — any pack graph: template ⊕ upstream artifacts → <id>.html (kit/elan-organ/html-report.ts)
    'organ-html-report': organHtmlReportHandler,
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
