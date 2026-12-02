// GRAPH-VIEW-ADAPTER-RELEASE-RUN (0.4.12 · P1 · 내부 문서 `GRAPH-LOOP-VIEW` §6 ③):
// Projects `release-loop` events (`GraphProgressObservation` stream and persisted
// `GraphRunState` ledgers from `graphs/release/release-loop.yaml`) into the canonical
// `graph.view` event grammar (`cut -> gate -> rehearsal -> publish -> rail`).
// Zero screen-only state: every stage, shard lane, decision, and HITL checkpoint comes
// strictly from the source events/ledger.

import type { GraphProgressObservation } from '../graph-runner/graph-progress-observation.js';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import type {
  GraphViewCheckpointStatus,
  GraphViewEvent,
  GraphViewLoopStatus,
  GraphViewStageStatus,
} from './model.js';

export type ReleaseRunStageId = 'cut' | 'gate' | 'rehearsal' | 'publish' | 'rail';

export interface ReleaseRunStageSpec {
  readonly id: ReleaseRunStageId;
  readonly label: string;
  readonly nodes: readonly string[];
  readonly terminalNode: string;
  readonly nextStage?: ReleaseRunStageId;
}

export const RELEASE_RUN_STAGE_SPECS: readonly ReleaseRunStageSpec[] = [
  {
    id: 'cut',
    label: 'cut',
    nodes: [
      'traffic-prep',
      'cut-branch',
      'gate-image-prebuild',
      'readiness-countdown',
      'traffic-cut-start',
      'cutoff',
      'checklist-gate',
      'regression-suite',
      'prefetch',
      'pre-gate-join',
    ],
    terminalNode: 'pre-gate-join',
    nextStage: 'gate',
  },
  {
    id: 'gate',
    label: 'gate',
    nodes: [
      'cloud-approval-check',
      'approve-cloud-elastic',
      'cloud-join',
      'pod-reuse-prep',
      'gate',
      'cloud-leave-ok',
      'cloud-leave-fail',
      'cloud-leave-error',
      'cloud-leave-join-fail',
      'gate-cutover-switch',
      'emergency-switch',
      'emergency-gate',
      'receipt-audit',
      'residual-run',
      'receipt-audit-recheck',
      'gate-triage',
      'gate-repair-recovery',
      'gate-heal-decision',
      'gate-same-run-recheck',
      'traffic-gate-passed',
    ],
    terminalNode: 'traffic-gate-passed',
    nextStage: 'rehearsal',
  },
  {
    id: 'rehearsal',
    label: 'rehearsal',
    nodes: [
      'mac-smoke',
      'pwa',
      'export-check',
      'pre-prepare-join',
      'prepare',
      'upgrade',
      'tui',
      'docs',
      'known-issues',
      'notes-check',
      'notes-repair',
      'notes-recheck',
    ],
    terminalNode: 'notes-check',
    nextStage: 'publish',
  },
  {
    id: 'publish',
    label: 'publish',
    nodes: [
      'auto-approve',
      'approve-publish',
      'approve-continue',
      'publish',
      'npm-publish',
      'traffic-npm-published',
      'docs-land',
      'version-dev-bump',
      'release-post-publish-join',
    ],
    terminalNode: 'release-post-publish-join',
    nextStage: 'rail',
  },
  {
    id: 'rail',
    label: 'rail',
    nodes: [
      'verify',
      'traffic-verify-complete',
      'pwa-formal-update',
      'vault-note',
      'release-story',
      'ops-upgrade',
    ],
    terminalNode: 'ops-upgrade',
  },
] as const;

const NODE_TO_STAGE = new Map<string, ReleaseRunStageSpec>();
for (const spec of RELEASE_RUN_STAGE_SPECS) {
  for (const node of spec.nodes) NODE_TO_STAGE.set(node, spec);
}

const HITL_CHECKPOINTS: Readonly<Record<string, { checkpoint: string; actor: string; summary: string }>> = {
  'approve-cloud-elastic': { checkpoint: 'gate:cloud-elastic', actor: 'OP', summary: 'cloud elastic approval' },
  'gate-repair-recovery': { checkpoint: 'gate:repair-recovery', actor: 'REL', summary: 'gate repair recovery' },
  'gate-heal-decision': { checkpoint: 'gate:heal-decision', actor: 'REL', summary: 'gate heal decision' },
  'approve-publish': { checkpoint: 'publish', actor: 'JUD', summary: 'publish signature' },
  'approve-continue': { checkpoint: 'publish:continue', actor: 'JUD', summary: 'continue publish' },
};

const DECISION_NODES = new Set([
  'cutoff',
  'gate-cutover-switch',
  'emergency-switch',
  'gate-triage',
  'auto-approve',
]);

const REWORK_NODES = new Set(['residual-run', 'receipt-audit-recheck', 'notes-repair', 'notes-recheck']);
const PARALLEL_LANE_BASES = new Set(['gate', 'checklist-gate', 'regression-suite', 'prefetch', 'mac-smoke', 'pwa', 'export-check', 'docs-land', 'version-dev-bump']);

export function isReleaseRunGraphId(graphId: string): boolean {
  const normalized = graphId.trim().toLowerCase();
  return normalized === 'release-loop' || normalized === 'release' || normalized === 'release-run';
}

export function releaseRunStageForNode(nodeId: string): ReleaseRunStageSpec | undefined {
  const exact = NODE_TO_STAGE.get(nodeId);
  if (exact) return exact;
  const base = nodeId.split(/[:/]/, 1)[0] ?? nodeId;
  return NODE_TO_STAGE.get(base);
}

function stageIndexOf(stageId: ReleaseRunStageId): number {
  return RELEASE_RUN_STAGE_SPECS.findIndex((spec) => spec.id === stageId);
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

export interface ReleaseRunAdapterOptions {
  readonly lead?: string;
  readonly title?: string;
}

export interface ReleaseRunGraphViewAdapter {
  observe(event: GraphProgressObservation): GraphViewEvent[];
  settle(atMs: number): GraphViewEvent[];
  readonly events: readonly GraphViewEvent[];
}

interface TrackedReleaseLoop {
  ended: boolean;
  stages: Map<ReleaseRunStageId, GraphViewStageStatus>;
  reworkRounds: Map<ReleaseRunStageId, number>;
  activeNestedLoopIds: Map<ReleaseRunStageId, string>;
  hasFailedNode: boolean;
}

/**
 * Stateful live projector for `release-loop` `GraphProgressObservation` streams.
 * Pre-queues all 5 release stages (`cut -> gate -> rehearsal -> publish -> rail`),
 * projects shard/parallel lanes, judge/triage decisions, nested recheck/repair rounds,
 * and HITL checkpoints (`publish`, `gate:cloud-elastic`, etc.).
 */
export function createReleaseRunGraphViewAdapter(
  options: ReleaseRunAdapterOptions = {},
): ReleaseRunGraphViewAdapter {
  const events: GraphViewEvent[] = [];
  const loops = new Map<string, TrackedReleaseLoop>();
  const push = (next: GraphViewEvent[]): GraphViewEvent[] => {
    events.push(...next);
    return next;
  };

  return {
    events,
    observe(event) {
      if (!isReleaseRunGraphId(event.graphId)) return [];
      const at = parseAtMs(event.at, 0);
      const loopId = `${event.graphId}:${event.runId}`;
      const out: GraphViewEvent[] = [];
      let loop = loops.get(loopId);
      if (!loop) {
        const stages = new Map<ReleaseRunStageId, GraphViewStageStatus>();
        for (const spec of RELEASE_RUN_STAGE_SPECS) stages.set(spec.id, 'queued');
        loop = {
          ended: false,
          stages,
          reworkRounds: new Map(),
          activeNestedLoopIds: new Map(),
          hasFailedNode: false,
        };
        loops.set(loopId, loop);
        out.push({
          type: 'loop.started',
          loopId,
          at,
          kind: 'release',
          lead: options.lead ?? 'REL',
          title: options.title ?? (event.dryRun ? `${event.runId.slice(0, 8)} · dry run` : event.runId.slice(0, 8)),
        });
        for (const spec of RELEASE_RUN_STAGE_SPECS) {
          out.push({ type: 'stage.changed', loopId, at, stage: spec.id, label: spec.label, status: 'queued' });
        }
      }
      if (loop.ended) return push(out);

      const spec = releaseRunStageForNode(event.nodeId);
      const status = observationStageStatus(event.kind);
      const baseNode = event.nodeId.split(/[:/]/, 1)[0] ?? event.nodeId;
      const laneSuffix = event.nodeId.includes(':') ? event.nodeId.slice(event.nodeId.indexOf(':') + 1) : undefined;

      if (spec) {
        const idx = stageIndexOf(spec.id);
        for (let i = 0; i < idx; i += 1) {
          const prev = RELEASE_RUN_STAGE_SPECS[i]!;
          if (loop.stages.get(prev.id) === 'running') {
            loop.stages.set(prev.id, 'done');
            out.push({ type: 'stage.changed', loopId, at, stage: prev.id, label: prev.label, status: 'done' });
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
          out.push({ type: 'stage.changed', loopId, at, stage: spec.id, label: spec.label, status: nextStageStatus });
        }

        // Parallel gate shard / pre-gate / rehearsal lanes + retried nodes.
        if (
          laneSuffix !== undefined
          || PARALLEL_LANE_BASES.has(baseNode)
          || event.kind === 'retrying'
          || event.kind === 'failed'
          || event.attempt > 1
        ) {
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

        // Nested residual-run / notes-repair rework rounds.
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
              kind: 'rework',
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

        // Judge/switch decision events.
        if (DECISION_NODES.has(baseNode) && (event.kind === 'completed' || event.kind === 'failed')) {
          out.push({
            type: 'decision.made',
            loopId,
            at,
            question: baseNode,
            choice: event.kind === 'completed' ? 'proceed' : 'fallback',
            route: baseNode === 'gate-triage' ? 'model' : 'code',
          });
        }

        // HITL approval checkpoints.
        const cpMeta = HITL_CHECKPOINTS[baseNode];
        if (cpMeta) {
          const cpStatus: GraphViewCheckpointStatus =
            event.kind === 'started' || event.kind === 'retrying'
              ? 'waiting'
              : event.kind === 'completed'
                ? 'passed'
                : 'rejected';
          out.push({
            type: 'checkpoint.changed',
            loopId,
            at,
            checkpoint: cpMeta.checkpoint,
            status: cpStatus,
            actor: cpMeta.actor,
            summary: cpMeta.summary,
          });
        }
      }

      if (event.kind === 'failed') loop.hasFailedNode = true;
      else if (event.kind === 'completed' && spec && !spec.nextStage && baseNode === spec.terminalNode) {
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
 * Pure projection of a persisted `GraphRunState` ledger for a `release-loop` run into
 * canonical `GraphViewEvent[]` (`cut -> gate -> rehearsal -> publish -> rail`).
 */
export function projectReleaseRunGraph(
  state: GraphRunState,
  options: ReleaseRunAdapterOptions = {},
): GraphViewEvent[] {
  const startedAt = parseAtMs(state.startedAt, 0);
  const loopId = `${state.graphId}:${state.runId}`;
  const out: GraphViewEvent[] = [];
  const inputObj = state.input && typeof state.input === 'object' && !Array.isArray(state.input)
    ? (state.input as Record<string, unknown>)
    : undefined;
  const versionTitle = typeof inputObj?.version === 'string' && inputObj.version.trim()
    ? inputObj.version.trim()
    : state.boardEdition?.version?.trim() || state.runId.slice(0, 8);

  out.push({
    type: 'loop.started',
    loopId,
    at: startedAt,
    kind: 'release',
    lead: options.lead ?? 'REL',
    title: options.title ?? versionTitle,
  });

  const stageStatus = new Map<ReleaseRunStageId, GraphViewStageStatus>();
  for (const spec of RELEASE_RUN_STAGE_SPECS) {
    stageStatus.set(spec.id, 'queued');
    out.push({ type: 'stage.changed', loopId, at: startedAt, stage: spec.id, label: spec.label, status: 'queued' });
  }

  let lastAt = startedAt;
  const reworkCount = new Map<ReleaseRunStageId, number>();

  for (const node of state.nodes) {
    const nodeStart = parseAtMs(node.startedAt, lastAt);
    const nodeEnd = parseAtMs(node.endedAt, nodeStart);
    lastAt = Math.max(lastAt, nodeEnd);
    const spec = releaseRunStageForNode(node.nodeId);
    if (!spec) continue;

    const idx = stageIndexOf(spec.id);
    for (let i = 0; i < idx; i += 1) {
      const prev = RELEASE_RUN_STAGE_SPECS[i]!;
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
    const laneSuffix = node.nodeId.includes(':') ? node.nodeId.slice(node.nodeId.indexOf(':') + 1) : undefined;
    if (laneSuffix !== undefined || PARALLEL_LANE_BASES.has(baseNode) || !node.ok) {
      out.push({
        type: 'worker.changed',
        loopId,
        at: nodeEnd,
        worker: node.nodeId,
        stage: spec.id,
        lane: laneSuffix ?? node.nodeId,
        ...(spec.nextStage ? { joinTo: spec.nextStage } : {}),
        status: node.ok ? 'done' : 'failed',
      });
    }

    if (REWORK_NODES.has(baseNode)) {
      const round = (reworkCount.get(spec.id) ?? 0) + 1;
      reworkCount.set(spec.id, round);
      const nestedId = `${loopId}:${spec.id}:r${round}`;
      const nestedStatus: Exclude<GraphViewLoopStatus, 'running'> = node.ok ? 'done' : 'failed';
      out.push({
        type: 'loop.started',
        loopId: nestedId,
        at: nodeStart,
        kind: 'rework',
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
    } else if (node.nodeId === spec.terminalNode) {
      stageStatus.set(spec.id, 'done');
      out.push({ type: 'stage.changed', loopId, at: nodeEnd, stage: spec.id, label: spec.label, status: 'done' });
    }

    const cpMeta = HITL_CHECKPOINTS[baseNode];
    if (cpMeta) {
      out.push({
        type: 'checkpoint.changed',
        loopId,
        at: nodeEnd,
        checkpoint: cpMeta.checkpoint,
        status: node.ok ? 'passed' : 'rejected',
        actor: node.decidedBy ?? cpMeta.actor,
        summary: cpMeta.summary,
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
    const spec = releaseRunStageForNode(state.currentNode.nodeId);
    if (spec && stageStatus.get(spec.id) !== 'running') {
      stageStatus.set(spec.id, 'running');
      out.push({ type: 'stage.changed', loopId, at: currentAt, stage: spec.id, label: spec.label, status: 'running' });
    }
  }

  if (state.pending) {
    const pendingAt = parseAtMs(state.pending.since, lastAt);
    lastAt = Math.max(lastAt, pendingAt);
    const basePending = state.pending.nodeId.split(/[:/]/, 1)[0] ?? state.pending.nodeId;
    const cpMeta = HITL_CHECKPOINTS[basePending];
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
      checkpoint: cpMeta?.checkpoint ?? state.pending.nodeId,
      status: cpStatus,
      actor: state.pending.decidedBy ?? cpMeta?.actor ?? 'JUD',
      summary: state.pending.message || cpMeta?.summary,
    });
  }

  const terminal = mapRunStatus(state.status);
  if (terminal) {
    const endedAt = parseAtMs(state.finishedAt ?? state.stoppedAt ?? state.cancelledAt, lastAt);
    if (terminal === 'done') {
      for (const spec of RELEASE_RUN_STAGE_SPECS) {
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
