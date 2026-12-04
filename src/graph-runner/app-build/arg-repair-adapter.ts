/**
 * APP-BUILD-ARG-WIRING — Adaptive Runtime Graph (ARG) repair supervisor for app-build runs.
 *
 * Mirrors the release-loop `appendNode` contract (`scripts/release-loop/adaptive-gate-heal-adapter.ts`):
 *   measured failure/verification event -> deterministic proposal -> contract & visit-budget validation
 *   -> durable ledger receipt -> run-local append & same-run resume (with atomic rollback on failure).
 *
 * A skeleton app-build YAML stays minimal (no static repair branches needed); repair nodes and edges
 * are appended dynamically inside the same run, strictly bounded by node `maxVisits` and `APP_BUILD_MAX_REPAIRS`.
 */
import { createHash } from 'node:crypto';
import type { GraphEvent, GraphEventBus, GraphEventScope } from '../graph-events.js';
import { APP_BUILD_MAX_REPAIRS } from './contracts.js';
import { isRecord } from '../../primitives/guards.js';

export const APP_BUILD_REPAIR_NEEDED_EVENT = 'app-build.repair.needed';
export const APP_BUILD_ARG_NODE_PREFIX = 'app-build-arg-repair-';
export const APP_BUILD_ARG_SUBSCRIBER_ID = 'arg-app-build-repair';

export const APP_BUILD_REPAIR_CAUSES = [
  'plan', 'generation', 'verification', 'seed_missing', 'route_auth', 'build_error',
] as const;
export type AppBuildRepairCause = (typeof APP_BUILD_REPAIR_CAUSES)[number];

export const APP_BUILD_REPAIR_PHASES = ['files', 'verify-repair', 'acceptance'] as const;
export type AppBuildRepairPhase = (typeof APP_BUILD_REPAIR_PHASES)[number];

export const APP_BUILD_REPAIR_SOURCE_NODES = [
  'classify-files', 'classify-verify', 'classify-acceptance', 'files', 'verify-repair', 'acceptance',
] as const;
export type AppBuildRepairSourceNode = (typeof APP_BUILD_REPAIR_SOURCE_NODES)[number];

export interface AppBuildArgRepairNode {
  readonly nodeId: string;
  readonly kind: 'capability';
  readonly recipe: 'none';
  readonly requires: 'app-build.repair-note@1';
  readonly maxVisits: 1;
  readonly input: {
    readonly cause: AppBuildRepairCause;
    readonly phase: AppBuildRepairPhase;
    readonly diagnosticSha256: string;
    readonly runId: string;
    readonly diagnosticExcerpt?: string;
  };
}

export interface AppBuildArgAppendNodeRequest {
  readonly graphId: string;
  readonly runId: string;
  /** Stable bus event identity; append idempotency is keyed by (graphId, runId, eventId). */
  readonly eventId: string;
  readonly afterNodeId: AppBuildRepairSourceNode;
  readonly node: AppBuildArgRepairNode;
  readonly resumeFrom: string;
  readonly returnTo: string;
  readonly failureTo: 'failed';
  readonly visitState: { readonly returnToVisits: number; readonly appendedRepairs: number };
  readonly visitLimits: { readonly returnToMaxVisits: number; readonly maxAppendedRepairs: number };
}

export interface AppBuildArgAppendNodeReceipt {
  readonly disposition: 'appended' | 'already-appended';
  readonly graphRevision: number;
}

export type AppBuildArgAppendNode = (request: AppBuildArgAppendNodeRequest) =>
  Promise<AppBuildArgAppendNodeReceipt>;

export interface AppBuildRepairEventData {
  readonly phase: AppBuildRepairPhase;
  readonly cause: AppBuildRepairCause;
  readonly diagnosticSha256: string;
  readonly diagnosticExcerpt?: string;
  readonly returnTo: string;
  readonly visitState: { readonly returnToVisits: number; readonly appendedRepairs: number };
  readonly visitLimits: { readonly returnToMaxVisits: number; readonly maxAppendedRepairs: number };
}

export type AppBuildArgPlan =
  | {
    readonly action: 'append-repair-and-resume';
    readonly request: AppBuildArgAppendNodeRequest;
  }
  | {
    readonly action: 'skip';
    readonly reason: string;
  };

export interface AppBuildArgAdapterDeps {
  readonly appendNode: AppBuildArgAppendNode;
  /** Optional supervisor override for simulations / negative-control tests. */
  readonly propose?: (event: GraphEvent, planned: AppBuildArgPlan) => AppBuildArgPlan | Promise<AppBuildArgPlan>;
  readonly onPlan?: (plan: AppBuildArgPlan, event: GraphEvent) => void | Promise<void>;
}

export function isAppBuildRepairCause(value: unknown): value is AppBuildRepairCause {
  return typeof value === 'string' && (APP_BUILD_REPAIR_CAUSES as readonly string[]).includes(value);
}

export function isAppBuildArgNodeId(nodeId: string): boolean {
  return /^app-build-arg-repair-(?:plan|generation|verification|seed_missing|route_auth|build_error)-[a-f0-9]{12}$/u.test(nodeId);
}

/** Deterministic ARG repair node id derived from (runId, eventId, cause). */
export function appBuildArgRepairNodeId(runId: string, eventId: string, cause: AppBuildRepairCause): string {
  const digest = createHash('sha256').update(`${runId}\0${eventId}\0${cause}`).digest('hex').slice(0, 12);
  return `${APP_BUILD_ARG_NODE_PREFIX}${cause}-${digest}`;
}

function parseEventData(event: GraphEvent): AppBuildRepairEventData {
  const value = event.data;
  if (!isRecord(value)
    || !(APP_BUILD_REPAIR_PHASES as readonly string[]).includes(String(value.phase))
    || !isAppBuildRepairCause(value.cause)
    || typeof value.diagnosticSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(value.diagnosticSha256)
    || typeof value.returnTo !== 'string' || !value.returnTo.trim()
    || !isRecord(value.visitState) || !isRecord(value.visitLimits)) {
    throw new Error('app-build.repair.needed contains invalid failure evidence');
  }
  const returnToVisits = value.visitState.returnToVisits;
  const appendedRepairs = value.visitState.appendedRepairs;
  const returnToMaxVisits = value.visitLimits.returnToMaxVisits;
  const maxAppendedRepairs = value.visitLimits.maxAppendedRepairs;
  if (typeof returnToVisits !== 'number' || !Number.isSafeInteger(returnToVisits) || returnToVisits < 0
    || typeof appendedRepairs !== 'number' || !Number.isSafeInteger(appendedRepairs) || appendedRepairs < 0
    || typeof returnToMaxVisits !== 'number' || !Number.isSafeInteger(returnToMaxVisits) || returnToMaxVisits < 1
    || typeof maxAppendedRepairs !== 'number' || !Number.isSafeInteger(maxAppendedRepairs) || maxAppendedRepairs < 1) {
    throw new Error('app-build.repair.needed contains invalid visit budget state');
  }
  return {
    phase: value.phase as AppBuildRepairPhase,
    cause: value.cause,
    diagnosticSha256: value.diagnosticSha256,
    ...(typeof value.diagnosticExcerpt === 'string' ? { diagnosticExcerpt: value.diagnosticExcerpt } : {}),
    returnTo: value.returnTo,
    visitState: { returnToVisits, appendedRepairs },
    visitLimits: { returnToMaxVisits, maxAppendedRepairs },
  };
}

/** Deterministic supervisor planner: proposes one bounded capability repair node when visit budgets allow. */
export function planAppBuildArgRepair(input: {
  readonly graphId: string;
  readonly runId: string;
  readonly eventId: string;
  readonly afterNodeId: AppBuildRepairSourceNode;
  readonly data: AppBuildRepairEventData;
}): AppBuildArgPlan {
  const { graphId, runId, eventId, afterNodeId, data } = input;
  const effectiveMaxAppends = Math.min(data.visitLimits.maxAppendedRepairs, APP_BUILD_MAX_REPAIRS);
  if (data.visitState.appendedRepairs >= effectiveMaxAppends) {
    return { action: 'skip', reason: 'app-build-arg-repair-budget-exhausted' };
  }
  if (data.visitState.returnToVisits >= data.visitLimits.returnToMaxVisits) {
    return { action: 'skip', reason: 'app-build-arg-return-visit-limit-reached' };
  }
  const nodeId = appBuildArgRepairNodeId(runId, eventId, data.cause);
  const node: AppBuildArgRepairNode = {
    nodeId,
    kind: 'capability',
    recipe: 'none',
    requires: 'app-build.repair-note@1',
    maxVisits: 1,
    input: {
      cause: data.cause,
      phase: data.phase,
      diagnosticSha256: data.diagnosticSha256,
      runId,
      ...(data.diagnosticExcerpt ? { diagnosticExcerpt: data.diagnosticExcerpt } : {}),
    },
  };
  return {
    action: 'append-repair-and-resume',
    request: {
      graphId,
      runId,
      eventId,
      afterNodeId,
      node,
      resumeFrom: nodeId,
      returnTo: data.returnTo,
      failureTo: 'failed',
      visitState: data.visitState,
      visitLimits: {
        returnToMaxVisits: data.visitLimits.returnToMaxVisits,
        maxAppendedRepairs: effectiveMaxAppends,
      },
    },
  };
}

/** Subscribes to `app-build.repair.needed` on the run bus, plans a repair append, and invokes `deps.appendNode`. */
export function registerAppBuildArgAdapter(
  bus: GraphEventBus,
  scope: GraphEventScope,
  deps: AppBuildArgAdapterDeps,
): () => void {
  if (!bus.hasType(APP_BUILD_REPAIR_NEEDED_EVENT)) bus.registerType(APP_BUILD_REPAIR_NEEDED_EVENT);
  return bus.subscribe(async (event) => {
    if (event.type !== APP_BUILD_REPAIR_NEEDED_EVENT || event.graphId !== scope.graphId
      || event.runId !== scope.runId || event.source.kind !== 'node'
      || typeof event.source.nodeId !== 'string'
      || !(APP_BUILD_REPAIR_SOURCE_NODES as readonly string[]).includes(event.source.nodeId)
      || scope.dryRun === true || event.data?.dryRun === true) return;
    const data = parseEventData(event);
    const planned = planAppBuildArgRepair({
      graphId: event.graphId,
      runId: event.runId,
      eventId: event.eventId,
      afterNodeId: event.source.nodeId as AppBuildRepairSourceNode,
      data,
    });
    const plan = deps.propose ? await deps.propose(event, planned) : planned;
    await deps.onPlan?.(plan, event);
    if (plan.action !== 'append-repair-and-resume') return;
    const receipt = await deps.appendNode(plan.request);
    if (!Number.isSafeInteger(receipt.graphRevision) || receipt.graphRevision < 1
      || !['appended', 'already-appended'].includes(receipt.disposition)) {
      throw new Error(`ARG appendNode returned an invalid receipt for ${plan.request.node.nodeId}`);
    }
  }, { type: APP_BUILD_REPAIR_NEEDED_EVENT });
}
