// GRAPH-VIEW-ADAPTER-APP-BUILD (0.4.12 · P1 · 내부 문서 `GRAPH-LOOP-VIEW` §6 ②):
// Projects real `app-build` graph events (`GraphProgressObservation` stream and persisted
// `GraphRunState` ledgers from `plugins/elanous-app-build/graph/app-build.yaml`) into the
// canonical `graph.view` event grammar (`GraphViewEvent`). Zero screen-only state: every
// stage, lane, nested repair/reflection round, decision, and HITL checkpoint comes solely
// from source events/ledgers.

import type { GraphProgressObservation } from '../graph-runner/graph-progress-observation.js';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import type {
  GraphViewCheckpointStatus,
  GraphViewEvent,
  GraphViewLoopStatus,
  GraphViewStageStatus,
} from './model.js';

export type AppBuildStageId = 'intent' | 'arch' | 'code' | 'verify' | 'deploy';

export interface AppBuildStageSpec {
  readonly id: AppBuildStageId;
  readonly label: string;
  readonly nodes: readonly string[];
  readonly terminalNode: string;
  readonly nextStage?: AppBuildStageId;
}

export const APP_BUILD_STAGE_SPECS: readonly AppBuildStageSpec[] = [
  {
    id: 'intent',
    label: 'intent',
    nodes: ['source-reserve', 'grounding', 'assumptions', 'source-items', 'source-read'],
    terminalNode: 'source-read',
    nextStage: 'arch',
  },
  {
    id: 'arch',
    label: 'arch',
    nodes: ['architecture', 'architecture-reflection', 'file-plan', 'architecture-pdf'],
    terminalNode: 'file-plan',
    nextStage: 'code',
  },
  {
    id: 'code',
    label: 'code',
    nodes: ['files', 'classify-files', 'repair-plan', 'repair-generation'],
    terminalNode: 'files',
    nextStage: 'verify',
  },
  {
    id: 'verify',
    label: 'verify',
    nodes: ['verify-repair', 'classify-verify', 'repair-verification', 'materialize'],
    terminalNode: 'materialize',
    nextStage: 'deploy',
  },
  {
    id: 'deploy',
    label: 'deploy',
    nodes: ['review-publish', 'publish-approval', 'publish'],
    terminalNode: 'publish',
  },
] as const;

const NODE_TO_STAGE = new Map<string, AppBuildStageSpec>();
for (const spec of APP_BUILD_STAGE_SPECS) {
  for (const node of spec.nodes) NODE_TO_STAGE.set(node, spec);
}

const CHECKPOINT_NODES = new Set(['review-publish', 'publish-approval']);
const DECISION_NODES = new Set(['architecture-reflection', 'classify-files', 'classify-verify']);
const REWORK_NODES = new Set(['architecture-reflection', 'repair-plan', 'repair-generation', 'repair-verification']);
const PARALLEL_LANE_PREFIXES = ['source-read', 'files'];

export function isAppBuildGraphId(graphId: string): boolean {
  const normalized = graphId.trim().toLowerCase();
  return normalized === 'app-build' || normalized === 'app_build' || normalized === 'app-build-plan';
}

export function appBuildStageForNode(nodeId: string): AppBuildStageSpec | undefined {
  const exact = NODE_TO_STAGE.get(nodeId);
  if (exact) return exact;
  const base = nodeId.split(/[:/]/, 1)[0] ?? nodeId;
  return NODE_TO_STAGE.get(base);
}

function stageIndexOf(stageId: AppBuildStageId): number {
  return APP_BUILD_STAGE_SPECS.findIndex((spec) => spec.id === stageId);
}

function parseAtMs(iso: string | undefined, fallback: number): number {
  if (!iso) return fallback;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function observationStageStatus(kind: GraphProgressObservation['kind']): GraphViewStageStatus {
  switch (kind) {
    case 'started':
    case 'retrying':
      return 'running';
    case 'completed':
      return 'done';
    case 'failed':
      return 'failed';
  }
}

export interface AppBuildGraphViewAdapter {
  observe(event: GraphProgressObservation): GraphViewEvent[];
  settle(atMs: number): GraphViewEvent[];
  readonly events: readonly GraphViewEvent[];
}

export interface AppBuildAdapterOptions {
  readonly lead?: string;
  readonly title?: string;
}

interface TrackedAppBuildLoop {
  ended: boolean;
  stages: Map<AppBuildStageId, GraphViewStageStatus>;
  nodeAttempts: Map<string, number>;
  reworkRounds: Map<AppBuildStageId, number>;
  activeNestedLoopIds: Map<AppBuildStageId, string>;
  hasFailedNode: boolean;
  lastAt: number;
}

/**
 * Stateful live projector for `app-build` `GraphProgressObservation` events.
 * Emits all 5 canonical stages at `loop.started`, tracks parallel workers/lanes, nested
 * reflection/repair loops, decision points, and the `deploy:approval` HITL checkpoint.
 */
export function createAppBuildGraphViewAdapter(
  options: AppBuildAdapterOptions = {},
): AppBuildGraphViewAdapter {
  const events: GraphViewEvent[] = [];
  const loops = new Map<string, TrackedAppBuildLoop>();
  const push = (next: GraphViewEvent[]): GraphViewEvent[] => {
    events.push(...next);
    return next;
  };

  return {
    events,
    observe(event) {
      if (!isAppBuildGraphId(event.graphId)) return [];
      const at = parseAtMs(event.at, 0);
      const loopId = `${event.graphId}:${event.runId}`;
      const out: GraphViewEvent[] = [];
      let loop = loops.get(loopId);
      if (!loop) {
        const stages = new Map<AppBuildStageId, GraphViewStageStatus>();
        for (const spec of APP_BUILD_STAGE_SPECS) stages.set(spec.id, 'queued');
        loop = {
          ended: false,
          stages,
          nodeAttempts: new Map(),
          reworkRounds: new Map(),
          activeNestedLoopIds: new Map(),
          hasFailedNode: false,
          lastAt: at,
        };
        loops.set(loopId, loop);
        out.push({
          type: 'loop.started',
          loopId,
          at,
          kind: 'app_build',
          lead: options.lead ?? 'app-build',
          title: options.title ?? (event.dryRun ? `${event.runId.slice(0, 8)} · dry run` : event.runId.slice(0, 8)),
        });
        for (const spec of APP_BUILD_STAGE_SPECS) {
          out.push({
            type: 'stage.changed',
            loopId,
            at,
            stage: spec.id,
            label: spec.label,
            status: 'queued',
          });
        }
      }
      if (loop.ended) return push(out);
      loop.lastAt = Math.max(loop.lastAt, at);

      const spec = appBuildStageForNode(event.nodeId);
      const status = observationStageStatus(event.kind);
      const priorAttempt = loop.nodeAttempts.get(event.nodeId) ?? 0;
      loop.nodeAttempts.set(event.nodeId, Math.max(priorAttempt, event.attempt));

      if (spec) {
        // Complete any earlier still-running stage once execution advances forward.
        const currentIdx = stageIndexOf(spec.id);
        for (let i = 0; i < currentIdx; i += 1) {
          const prevSpec = APP_BUILD_STAGE_SPECS[i]!;
          if (loop.stages.get(prevSpec.id) === 'running') {
            loop.stages.set(prevSpec.id, 'done');
            out.push({ type: 'stage.changed', loopId, at, stage: prevSpec.id, label: prevSpec.label, status: 'done' });
          }
        }

        const nextStageStatus: GraphViewStageStatus =
          event.kind === 'failed'
            ? 'failed'
            : event.kind === 'completed' && event.nodeId === spec.terminalNode
              ? 'done'
              : 'running';
        if (loop.stages.get(spec.id) !== nextStageStatus) {
          loop.stages.set(spec.id, nextStageStatus);
          out.push({
            type: 'stage.changed',
            loopId,
            at,
            stage: spec.id,
            label: spec.label,
            status: nextStageStatus,
          });
        }

        // Parallel lane / retried worker projection.
        const baseNode = event.nodeId.split(/[:/]/, 1)[0] ?? event.nodeId;
        const laneSuffix = event.nodeId.includes(':') ? event.nodeId.slice(event.nodeId.indexOf(':') + 1) : undefined;
        const isParallelLane = PARALLEL_LANE_PREFIXES.includes(baseNode) && (laneSuffix !== undefined || event.attempt > 1);
        if (isParallelLane || event.kind === 'retrying' || event.kind === 'failed' || event.attempt > 1) {
          out.push({
            type: 'worker.changed',
            loopId,
            at,
            worker: event.nodeId,
            stage: spec.id,
            lane: laneSuffix ?? event.nodeId,
            ...(spec.nextStage ? { joinTo: spec.nextStage } : {}),
            status,
          });
        }

        // Nested reflection / repair sub-loop projection.
        if (REWORK_NODES.has(baseNode)) {
          if (event.kind === 'started' || event.kind === 'retrying') {
            const round = (loop.reworkRounds.get(spec.id) ?? 0) + 1;
            loop.reworkRounds.set(spec.id, round);
            const nestedId = `${loopId}:${spec.id}:r${round}`;
            loop.activeNestedLoopIds.set(spec.id, nestedId);
            out.push({
              type: 'loop.started',
              loopId: nestedId,
              at,
              kind: baseNode.startsWith('repair-') ? 'repair' : 'reflection',
              lead: baseNode,
              parentLoopId: loopId,
              parentNode: spec.id,
              round,
            });
            out.push({ type: 'stage.changed', loopId: nestedId, at, stage: baseNode, status: 'running' });
          } else {
            const nestedId = loop.activeNestedLoopIds.get(spec.id);
            if (nestedId) {
              const endStatus: Exclude<GraphViewLoopStatus, 'running'> = event.kind === 'completed' ? 'done' : 'failed';
              out.push({ type: 'stage.changed', loopId: nestedId, at, stage: baseNode, status: endStatus });
              out.push({ type: 'loop.ended', loopId: nestedId, at, status: endStatus });
              loop.activeNestedLoopIds.delete(spec.id);
            }
          }
        }

        // Decision nodes (reflection / failure-cause classification).
        if (DECISION_NODES.has(baseNode) && (event.kind === 'completed' || event.kind === 'failed')) {
          out.push({
            type: 'decision.made',
            loopId,
            at,
            question: baseNode,
            choice: event.kind === 'completed' ? 'proceed' : 'repair',
            route: baseNode === 'architecture-reflection' ? 'model' : 'code',
          });
        }

        // HITL / publish approval checkpoint projection.
        if (CHECKPOINT_NODES.has(baseNode)) {
          const checkpointStatus: GraphViewCheckpointStatus =
            event.kind === 'started' || event.kind === 'retrying'
              ? 'waiting'
              : event.kind === 'completed'
                ? 'passed'
                : 'rejected';
          out.push({
            type: 'checkpoint.changed',
            loopId,
            at,
            checkpoint: 'deploy:approval',
            status: checkpointStatus,
            actor: 'owner',
            summary: baseNode === 'review-publish' ? 'publish review' : 'publish approval',
          });
        }
      }

      if (event.kind === 'failed') loop.hasFailedNode = true;
      else if (event.kind === 'completed' && spec && !spec.nextStage && event.nodeId === spec.terminalNode) {
        loop.hasFailedNode = false;
      }

      return push(out);
    },
    settle(atMs) {
      const out: GraphViewEvent[] = [];
      for (const [loopId, loop] of loops) {
        if (loop.ended) continue;
        loop.ended = true;
        for (const [stageId, nestedId] of loop.activeNestedLoopIds) {
          out.push({ type: 'loop.ended', loopId: nestedId, at: atMs, status: 'cancelled' });
          loop.activeNestedLoopIds.delete(stageId);
        }
        const statuses = [...loop.stages.values()];
        const status: Exclude<GraphViewLoopStatus, 'running'> =
          statuses.includes('failed') || loop.hasFailedNode
            ? 'failed'
            : statuses.every((s) => s === 'done' || s === 'skipped')
              ? 'done'
              : 'cancelled';
        out.push({ type: 'loop.ended', loopId, at: atMs, status });
      }
      return push(out);
    },
  };
}

function mapRunStatus(status: GraphRunState['status']): Exclude<GraphViewLoopStatus, 'running'> | null {
  if (status === 'done') return 'done';
  if (status === 'failed' || status === 'budget-exceeded') return 'failed';
  if (status === 'cancelled') return 'cancelled';
  return null;
}

/**
 * Pure projection of a persisted `GraphRunState` ledger for an `app-build` run into `GraphViewEvent[]`.
 * Preserves deterministic stage status, repair/reflection nested loops, edge choices as decisions,
 * HITL `pending` approval checkpoints, and terminal loop status.
 */
export function projectAppBuildGraphRun(
  state: GraphRunState,
  options: AppBuildAdapterOptions = {},
): GraphViewEvent[] {
  const startedAt = parseAtMs(state.startedAt, 0);
  const loopId = `${state.graphId}:${state.runId}`;
  const out: GraphViewEvent[] = [];
  const inputObj = state.input && typeof state.input === 'object' && !Array.isArray(state.input)
    ? (state.input as Record<string, unknown>)
    : undefined;
  const derivedTitle = typeof inputObj?.appSlug === 'string' && inputObj.appSlug.trim()
    ? inputObj.appSlug.trim()
    : state.runId.slice(0, 8);

  out.push({
    type: 'loop.started',
    loopId,
    at: startedAt,
    kind: 'app_build',
    lead: options.lead ?? 'app-build',
    title: options.title ?? derivedTitle,
  });

  const stageStatus = new Map<AppBuildStageId, GraphViewStageStatus>();
  for (const spec of APP_BUILD_STAGE_SPECS) {
    stageStatus.set(spec.id, 'queued');
    out.push({ type: 'stage.changed', loopId, at: startedAt, stage: spec.id, label: spec.label, status: 'queued' });
  }

  const reworkCount = new Map<AppBuildStageId, number>();
  let lastAt = startedAt;

  for (const node of state.nodes) {
    const nodeStart = parseAtMs(node.startedAt, lastAt);
    const nodeEnd = parseAtMs(node.endedAt, nodeStart);
    lastAt = Math.max(lastAt, nodeEnd);
    const spec = appBuildStageForNode(node.nodeId);
    if (!spec) continue;

    // Advance any earlier still-running stage to done.
    const idx = stageIndexOf(spec.id);
    for (let i = 0; i < idx; i += 1) {
      const prev = APP_BUILD_STAGE_SPECS[i]!;
      if (stageStatus.get(prev.id) === 'running') {
        stageStatus.set(prev.id, 'done');
        out.push({ type: 'stage.changed', loopId, at: nodeStart, stage: prev.id, label: prev.label, status: 'done' });
      }
    }

    if (stageStatus.get(spec.id) !== 'running') {
      stageStatus.set(spec.id, 'running');
      out.push({ type: 'stage.changed', loopId, at: nodeStart, stage: spec.id, label: spec.label, status: 'running' });
    }

    const baseNode = node.nodeId.split(/[:/]/, 1)[0] ?? node.nodeId;
    if (REWORK_NODES.has(baseNode)) {
      const round = (reworkCount.get(spec.id) ?? 0) + 1;
      reworkCount.set(spec.id, round);
      const nestedId = `${loopId}:${spec.id}:r${round}`;
      const nestedStatus: Exclude<GraphViewLoopStatus, 'running'> = node.ok ? 'done' : 'failed';
      out.push({
        type: 'loop.started',
        loopId: nestedId,
        at: nodeStart,
        kind: baseNode.startsWith('repair-') ? 'repair' : 'reflection',
        lead: baseNode,
        parentLoopId: loopId,
        parentNode: spec.id,
        round,
      });
      out.push({ type: 'stage.changed', loopId: nestedId, at: nodeEnd, stage: baseNode, status: nestedStatus });
      out.push({ type: 'loop.ended', loopId: nestedId, at: nodeEnd, status: nestedStatus });
    }

    if (!node.ok) {
      stageStatus.set(spec.id, 'failed');
      out.push({ type: 'stage.changed', loopId, at: nodeEnd, stage: spec.id, label: spec.label, status: 'failed' });
      out.push({
        type: 'worker.changed',
        loopId,
        at: nodeEnd,
        worker: node.nodeId,
        stage: spec.id,
        lane: node.nodeId,
        ...(spec.nextStage ? { joinTo: spec.nextStage } : {}),
        status: 'failed',
      });
    } else if (node.nodeId === spec.terminalNode) {
      stageStatus.set(spec.id, 'done');
      out.push({ type: 'stage.changed', loopId, at: nodeEnd, stage: spec.id, label: spec.label, status: 'done' });
    }

    if (CHECKPOINT_NODES.has(baseNode)) {
      out.push({
        type: 'checkpoint.changed',
        loopId,
        at: nodeEnd,
        checkpoint: 'deploy:approval',
        status: node.ok ? 'passed' : 'rejected',
        actor: node.decidedBy ?? 'owner',
        summary: baseNode === 'review-publish' ? 'publish review' : 'publish approval',
      });
    }
  }

  for (const choice of state.edgeChoices ?? []) {
    out.push({
      type: 'decision.made',
      loopId,
      at: lastAt,
      question: `${choice.from} route`,
      choice: choice.to ?? choice.via,
      route: choice.via === 'when' ? 'code' : 'model',
    });
  }

  if (state.currentNode) {
    const currentAt = parseAtMs(state.currentNode.startedAt, lastAt);
    lastAt = Math.max(lastAt, currentAt);
    const spec = appBuildStageForNode(state.currentNode.nodeId);
    if (spec && stageStatus.get(spec.id) !== 'running') {
      stageStatus.set(spec.id, 'running');
      out.push({ type: 'stage.changed', loopId, at: currentAt, stage: spec.id, label: spec.label, status: 'running' });
    }
  }

  if (state.pending) {
    const pendingAt = parseAtMs(state.pending.since, lastAt);
    lastAt = Math.max(lastAt, pendingAt);
    const pendingSpec = appBuildStageForNode(state.pending.nodeId);
    const checkpointId = pendingSpec ? `${pendingSpec.id}:approval` : `${state.pending.nodeId}:approval`;
    const cpStatus: GraphViewCheckpointStatus =
      state.pending.decision === 'approved'
        ? 'passed'
        : state.pending.decision === 'rejected'
          ? 'rejected'
          : 'waiting';
    out.push({
      type: 'checkpoint.changed',
      loopId,
      at: pendingAt,
      checkpoint: checkpointId,
      status: cpStatus,
      actor: state.pending.decidedBy ?? 'owner',
      summary: state.pending.message,
    });
  }

  const terminal = mapRunStatus(state.status);
  if (terminal) {
    const endedAt = parseAtMs(state.finishedAt ?? state.stoppedAt ?? state.cancelledAt, lastAt);
    if (terminal === 'done') {
      for (const spec of APP_BUILD_STAGE_SPECS) {
        if (stageStatus.get(spec.id) === 'running') {
          stageStatus.set(spec.id, 'done');
          out.push({ type: 'stage.changed', loopId, at: endedAt, stage: spec.id, label: spec.label, status: 'done' });
        }
      }
    }
    out.push({ type: 'loop.ended', loopId, at: endedAt, status: terminal });
  }

  return out;
}
