import type { GraphNodeLifecycleEvent } from '../runner-types.js';
import type { GraphNodeProgressData } from '../node-progress.js';

/** Process-wide node lifecycle listeners. A TUI that is idle still hears a node end. */
const graphNodeLifecycleListenerSet = new Set<(event: GraphNodeLifecycleEvent) => void>();

export function emitGraphNodeLifecycle(event: GraphNodeLifecycleEvent, reportHookFailure: (error: unknown) => void): void {
  for (const listener of graphNodeLifecycleListenerSet) {
    try { listener(event); }
    catch (error) { reportHookFailure(error); }
  }
}

export function onGraphNodeLifecycle(listener: (event: GraphNodeLifecycleEvent) => void): () => void {
  graphNodeLifecycleListenerSet.add(listener);
  return () => { graphNodeLifecycleListenerSet.delete(listener); };
}

/** A node-progress the run ledger recorded (ELS-GRAPH-LIVE-VIEW): the same structured fields, for in-process viewers. */
export interface GraphNodeProgressNotice {
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly visit: number;
  readonly dryRun: boolean;
  readonly at: string;
  readonly progress: GraphNodeProgressData;
}
const graphNodeProgressListenerSet = new Set<(notice: GraphNodeProgressNotice) => void>();
export function onGraphNodeProgress(listener: (notice: GraphNodeProgressNotice) => void): () => void {
  graphNodeProgressListenerSet.add(listener);
  return () => { graphNodeProgressListenerSet.delete(listener); };
}
export function emitGraphNodeProgress(notice: GraphNodeProgressNotice): void {
  for (const listener of graphNodeProgressListenerSet) {
    try { listener(notice); }
    catch { /* a viewer never changes the node */ }
  }
}

/**
 * One wake per run, not per node. Intermediate node ends stay on the lifecycle
 * listener (the queue). Only a finished run or a node parked for approval knocks.
 * A dry run never knocks. A retry that is not the run's final failure does not
 * reach here — runGraph only calls this on the way out.
 */
export interface GraphRunIdleWake {
  readonly graphId: string;
  readonly runId: string;
  readonly status: 'done' | 'failed' | 'awaiting-approval';
  readonly dryRun: boolean;
  readonly nodeId?: string;
}
const graphRunIdleWakeListenerSet = new Set<(wake: GraphRunIdleWake) => void>();
export function onGraphRunIdleWake(listener: (wake: GraphRunIdleWake) => void): () => void {
  graphRunIdleWakeListenerSet.add(listener);
  return () => { graphRunIdleWakeListenerSet.delete(listener); };
}
export function emitGraphRunIdleWake(state: { graphId: string; runId: string; status: string; dryRun?: boolean; pending?: { nodeId?: string } }): void {
  if (state.dryRun) return;
  if (state.status !== 'done' && state.status !== 'failed' && state.status !== 'awaiting-approval') return;
  const wake: GraphRunIdleWake = {
    graphId: state.graphId, runId: state.runId, status: state.status, dryRun: false,
    ...(state.status === 'awaiting-approval' && state.pending?.nodeId ? { nodeId: state.pending.nodeId } : {}),
  };
  for (const listener of graphRunIdleWakeListenerSet) {
    try { listener(wake); }
    catch { /* an idle door must not change the run outcome */ }
  }
}
