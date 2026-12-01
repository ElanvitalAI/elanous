// ELS-ORCH-TA-WORKER — TA graph worker over the neutral agent-events protocol and MsgStore task/result envelopes.
// Zero imports from src/els/**: emits standard AgentEvent `kind: 'child'` frames via AgentEventEmitter so els renders
// the TA run as a `⎔` graph tab with `graph-node` children, and returns a validated TaskResultEnvelope reply.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { getAgentEventEmitter, type AgentEventEmitter } from '../agent-events/emit.js';
import {
  onGraphNodeLifecycle,
  onGraphNodeProgress,
  onGraphRunIdleWake,
  runGraph,
  type GraphNodeProgressNotice,
  type GraphRunIdleWake,
} from '../graph-runner/runner.js';
import type { GraphNodeProgressData } from '../graph-runner/node-progress.js';
import type { GraphNodeLifecycleEvent, GraphRunOptions, GraphRunState } from '../graph-runner/runner-types.js';
import {
  validateMessageEnvelope,
  type MessageEnvelope,
  type TaskResultArtifact,
  type TaskResultEnvelope,
} from '../msg/msg-store.js';

export interface TaWorkerEnvelope {
  /** Request↔reply correlation id (ELS-ORCH-TASK-ENVELOPE). */
  readonly correlationId: string;
  /** Delegating coordinator seat that receives the result envelope. */
  readonly from: string;
  /** Worker sender address used on the result reply (defaults to canonical seat `TA`). */
  readonly to?: string;
  /** Checklist cell id carried in reply refs as `cell:<cellId>`. */
  readonly cellId: string;
  /** Path to the TA graph YAML file. */
  readonly graphPath: string;
  /** Optional graph label override (defaults to run.graphId or graphPath basename). */
  readonly graphId?: string;
  /** Structured inputs passed to `runGraph`. */
  readonly input?: Record<string, unknown>;
  /** Completion criterion from the coordinator's task envelope. */
  readonly doneWhen?: string;
  /** Optional parent ELS child id so the TA run nests under its delegator (ELS-ORCHESTRATION §7-5). */
  readonly parent?: string;
  /** Optional working directory metadata shown on the `⎔` tab. */
  readonly cwd?: string;
  /** Optional original request message id for `replyTo`. */
  readonly replyTo?: number;
  /** Optional explicit runId; generated automatically when omitted so events stay isolated per run. */
  readonly runId?: string;
  /** Optional artifact file paths expected from this TA run (hashed with SHA-256 when present). */
  readonly artifactPaths?: readonly string[];
  /** Additional graph runner options (handlers, deps, eventNow, etc.). */
  readonly runOptions?: GraphRunOptions;
}

export interface TaGraphEventSources {
  readonly onLifecycle: (listener: (event: GraphNodeLifecycleEvent) => void) => () => void;
  readonly onProgress: (listener: (notice: GraphNodeProgressNotice) => void) => () => void;
  readonly onRunEnd: (listener: (wake: GraphRunIdleWake) => void) => () => void;
}

export interface TaWorkerResultPoster {
  post(envelope: MessageEnvelope): unknown;
}

export interface TaWorkerDeps {
  /** Agent event emitter seam (defaults to `getAgentEventEmitter()`). */
  readonly emitter?: AgentEventEmitter | null;
  /** Graph runner seam (defaults to `runGraph`). */
  readonly runGraph?: typeof runGraph;
  /** Graph event subscription seam (defaults to global runner hooks). */
  readonly sources?: TaGraphEventSources;
  /** Optional MsgStore or custom poster that receives the validated result envelope. */
  readonly postResult?: (envelope: MessageEnvelope) => Promise<unknown> | unknown;
  /** Optional MsgStore instance; used when `postResult` is not provided. */
  readonly msgStore?: TaWorkerResultPoster;
}

export interface TaWorkerResult {
  readonly runId: string;
  readonly graphId: string;
  readonly runChildId: string;
  readonly status: GraphRunState['status'] | 'failed';
  readonly run?: GraphRunState;
  readonly reply: MessageEnvelope;
  readonly posted: boolean;
}

const defaultSources = (): TaGraphEventSources => ({
  onLifecycle: onGraphNodeLifecycle,
  onProgress: onGraphNodeProgress,
  onRunEnd: onGraphRunIdleWake,
});

const runChildIdFor = (runId: string): string => `graph:${runId}`;
const nodeChildIdFor = (runId: string, nodeId: string, visit: number): string => `graph:${runId}:n:${nodeId}:${visit}`;

function formatProgressLine(progress: GraphNodeProgressData): string {
  const parts: string[] = [];
  if (progress.phase) parts.push(progress.phase);
  if (progress.round !== undefined) parts.push(`r${progress.round}`);
  if (progress.target) parts.push(progress.target);
  if (progress.result) parts.push(`${progress.result.pass} pass · ${progress.result.fail} fail`);
  if (progress.note) parts.push(progress.note);
  return parts.join(' · ') || 'working';
}

export interface WireTaGraphEventsOpts {
  readonly emitter: AgentEventEmitter;
  readonly runId: string;
  readonly parent?: string;
  readonly cwd?: string;
  readonly sources?: TaGraphEventSources;
}

/**
 * Subscribe to graph-runner lifecycle/progress/idle-wake hooks for one `runId` and emit
 * neutral `AgentEvent` (`kind: 'child'`) frames so `els` displays one `⎔` tab row + node children.
 */
export function wireTaGraphEvents(opts: WireTaGraphEventsOpts): { dispose(): void; started(): boolean; ended(): boolean } {
  const sources = opts.sources ?? defaultSources();
  let runStarted = false;
  let runEnded = false;
  let blocked = false;
  const openNodes = new Map<string, string>(); // nodeId -> child id

  const ensureRun = (graphId: string): void => {
    if (runStarted) return;
    runStarted = true;
    opts.emitter.child.start({
      id: runChildIdFor(opts.runId),
      source: 'graph',
      label: `${graphId} · ${opts.runId.slice(0, 8)}`,
      ...(opts.parent ? { parent: opts.parent } : {}),
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
    });
  };

  const offLifecycle = sources.onLifecycle((event) => {
    if (event.dryRun || event.runId !== opts.runId) return;
    if (event.phase === 'start') {
      ensureRun(event.graphId);
      if (blocked) {
        blocked = false;
        opts.emitter.child.status(runChildIdFor(opts.runId), 'working');
      }
      const id = nodeChildIdFor(opts.runId, event.nodeId, event.visit);
      openNodes.set(event.nodeId, id);
      opts.emitter.child.start({
        id,
        source: 'graph-node',
        label: event.nodeId,
        parent: runChildIdFor(opts.runId),
      });
    } else if (event.phase === 'end') {
      const id = openNodes.get(event.nodeId);
      if (!id) return;
      openNodes.delete(event.nodeId);
      const ok = event.outcome !== 'fail';
      const summary = event.reason ?? (ok ? 'done' : 'failed');
      opts.emitter.child.end(id, ok, summary);
    }
  });

  const offProgress = sources.onProgress((notice) => {
    if (notice.dryRun || notice.runId !== opts.runId) return;
    const id = openNodes.get(notice.nodeId);
    if (!id) return;
    opts.emitter.child.progress(id, formatProgressLine(notice.progress));
  });

  const offRunEnd = sources.onRunEnd((wake) => {
    if (wake.dryRun || wake.runId !== opts.runId || !runStarted) return;
    if (wake.status === 'awaiting-approval') {
      blocked = true;
      opts.emitter.child.status(
        runChildIdFor(opts.runId),
        'blocked',
        wake.nodeId ? `awaiting approval · ${wake.nodeId}` : 'awaiting approval',
      );
      return;
    }
    runEnded = true;
    blocked = false;
    for (const [nodeId, id] of openNodes) {
      openNodes.delete(nodeId);
      opts.emitter.child.end(id, wake.status === 'done', wake.status);
    }
    opts.emitter.child.end(runChildIdFor(opts.runId), wake.status === 'done', wake.status);
  });

  return {
    started: () => runStarted,
    ended: () => runEnded,
    dispose() {
      offLifecycle();
      offProgress();
      offRunEnd();
      openNodes.clear();
    },
  };
}

function hashArtifacts(paths: readonly string[] | undefined): TaskResultArtifact[] {
  if (!paths || paths.length === 0) return [];
  const artifacts: TaskResultArtifact[] = [];
  for (const filePath of paths) {
    if (!filePath.trim() || !existsSync(filePath)) continue;
    const sha = createHash('sha256').update(readFileSync(filePath)).digest('hex');
    artifacts.push({ path: filePath, sha });
  }
  return artifacts;
}

export function buildTaResultEnvelope(input: {
  readonly envelope: TaWorkerEnvelope;
  readonly runId: string;
  readonly graphId: string;
  readonly state: 'done' | 'failed';
  readonly summary: string;
  readonly artifacts?: readonly TaskResultArtifact[];
}): MessageEnvelope {
  const from = input.envelope.to?.trim() || 'TA';
  const result: TaskResultEnvelope = {
    state: input.state,
    ...(input.artifacts && input.artifacts.length > 0 ? { artifacts: [...input.artifacts] } : {}),
    summary: input.summary,
  };
  return validateMessageEnvelope({
    from,
    to: input.envelope.from,
    kind: 'receipt',
    correlationId: input.envelope.correlationId,
    ...(input.envelope.replyTo !== undefined ? { replyTo: input.envelope.replyTo } : {}),
    refs: [`cell:${input.envelope.cellId}`, `run:${input.runId}`, `graph:${input.graphId}`],
    body: `[TA ${input.graphId} · ${input.state}] cell=${input.envelope.cellId} run=${input.runId.slice(0, 8)} — ${input.summary}`,
    result,
  });
}

/**
 * Delegate one coordinator work envelope to a TA graph run, emit live graph/node child events over
 * the neutral agent-events protocol, and return/post the validated result envelope.
 */
export async function runTaWorker(envelope: TaWorkerEnvelope, deps: TaWorkerDeps = {}): Promise<TaWorkerResult> {
  const runId = envelope.runId?.trim() || randomUUID();
  const fallbackGraphId = envelope.graphId?.trim() || basename(envelope.graphPath, '.yaml') || 'ta-graph';
  const emitter = deps.emitter === undefined ? getAgentEventEmitter() : deps.emitter;
  const execute = deps.runGraph ?? runGraph;
  const wire = emitter
    ? wireTaGraphEvents({
        emitter,
        runId,
        ...(envelope.parent ? { parent: envelope.parent } : {}),
        ...(envelope.cwd ? { cwd: envelope.cwd } : {}),
        ...(deps.sources ? { sources: deps.sources } : {}),
      })
    : undefined;

  let run: GraphRunState | undefined;
  let errorMessage: string | undefined;
  try {
    run = await execute(envelope.graphPath, {
      ...envelope.runOptions,
      runId,
      input: {
        ...(envelope.input ?? {}),
        correlationId: envelope.correlationId,
        cellId: envelope.cellId,
        ...(envelope.doneWhen ? { doneWhen: envelope.doneWhen } : {}),
      },
    });
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error);
  } finally {
    if (emitter && wire && wire.started() && !wire.ended() && (!run || run.status !== 'awaiting-approval')) {
      const ok = run?.status === 'done';
      emitter.child.end(runChildIdFor(runId), ok, errorMessage ?? run?.status ?? 'failed');
    }
    wire?.dispose();
    if (emitter) await emitter.flush();
  }

  const graphId = run?.graphId || fallbackGraphId;
  const status: TaWorkerResult['status'] = run ? run.status : 'failed';
  const state: 'done' | 'failed' = status === 'done' ? 'done' : 'failed';
  const summary = errorMessage
    ? `TA graph error: ${errorMessage}`
    : `TA graph ${graphId} finished with status=${status}`;
  const artifacts = hashArtifacts(envelope.artifactPaths);
  const reply = buildTaResultEnvelope({
    envelope,
    runId,
    graphId,
    state,
    summary,
    ...(artifacts.length > 0 ? { artifacts } : {}),
  });

  let posted = false;
  if (deps.postResult) {
    await deps.postResult(reply);
    posted = true;
  } else if (deps.msgStore) {
    deps.msgStore.post(reply);
    posted = true;
  }

  return {
    runId,
    graphId,
    runChildId: runChildIdFor(runId),
    status,
    ...(run ? { run } : {}),
    reply,
    posted,
  };
}

/**
 * Build a coordinator-to-TA work envelope without hardcoding any feature/demo graph id in core code.
 */
export function buildTaWorkEnvelope(opts: {
  readonly graphPath: string;
  readonly cellId: string;
  readonly correlationId: string;
  readonly from?: string;
  readonly to?: string;
  readonly graphId?: string;
  readonly doneWhen?: string;
  readonly parent?: string;
  readonly cwd?: string;
  readonly input?: Record<string, unknown>;
  readonly artifactPaths?: readonly string[];
  readonly runOptions?: GraphRunOptions;
}): TaWorkerEnvelope {
  return {
    correlationId: opts.correlationId,
    from: opts.from ?? 'OP',
    to: opts.to ?? 'TA',
    cellId: opts.cellId,
    graphPath: opts.graphPath,
    ...(opts.graphId ? { graphId: opts.graphId } : {}),
    ...(opts.doneWhen ? { doneWhen: opts.doneWhen } : {}),
    ...(opts.parent ? { parent: opts.parent } : {}),
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.input ? { input: opts.input } : {}),
    ...(opts.artifactPaths ? { artifactPaths: opts.artifactPaths } : {}),
    ...(opts.runOptions ? { runOptions: opts.runOptions } : {}),
  };
}
