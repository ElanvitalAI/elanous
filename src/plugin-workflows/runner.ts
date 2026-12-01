// ── PX-4 P4 / PLUGIN-WF-MISSIONS-TO-IR: WorkflowRunner thin facade over canonical Graph IR (`runGraph`) ──
// Legacy standalone step execution loop is retired; every workflow run lowers to Graph IR and runs via `runGraph`.

import { randomUUID } from 'node:crypto';
import { runPluginWorkflowViaGraph } from '../plugins/core/graph-ir-unit.js';
import type {
  SkillWorkflow,
  SkillWorkflowStep,
  WorkflowStepKind,
  WorkflowStepOnError,
  WorkflowRunState,
} from './types.js';

export const PLUGIN_WORKFLOWS_IR_LOWERED = true;

export type WorkflowStepDispatcher = (
  step: SkillWorkflowStep,
  args: Record<string, unknown>,
  runCtx: WorkflowStepRunCtx,
) => Promise<unknown>;

export interface WorkflowStepRunCtx {
  workflowId: string;
  runId: string;
  stepIndex: number;
  abortSignal: AbortSignal;
}

export interface WorkflowRunnerOpts {
  workflowsRoot: string;
  dispatchers: Record<WorkflowStepKind, WorkflowStepDispatcher>;
  onStepComplete?: (state: WorkflowRunState) => void | Promise<void>;
  onAskUser?: (stepId: string, args: Record<string, unknown>) => Promise<WorkflowStepOnError>;
  pluginId: string;
}

export interface StartRunOpts {
  args?: Record<string, unknown>;
  runId?: string;
  abortSignal?: AbortSignal;
}

export type WorkflowRunEvent =
  | { type: 'run-start'; state: WorkflowRunState }
  | { type: 'step-complete'; state: WorkflowRunState }
  | { type: 'run-end'; state: WorkflowRunState };

export type WorkflowRunListener = (event: WorkflowRunEvent) => void;

export class WorkflowRunner {
  private runs = new Map<string, {
    state: WorkflowRunState;
    abortCtl: AbortController;
    def: SkillWorkflow;
  }>();
  private listeners = new Set<WorkflowRunListener>();

  constructor(private readonly opts: WorkflowRunnerOpts) {}

  subscribe(fn: WorkflowRunListener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private emit(event: WorkflowRunEvent): void {
    for (const fn of this.listeners) {
      try { fn(event); } catch { /* never break the runner */ }
    }
  }

  async run(def: SkillWorkflow, startOpts: StartRunOpts = {}): Promise<WorkflowRunState> {
    const runId = startOpts.runId ?? randomUUID().slice(0, 8);
    const abortCtl = new AbortController();
    if (startOpts.abortSignal) {
      if (startOpts.abortSignal.aborted) abortCtl.abort();
      else startOpts.abortSignal.addEventListener('abort', () => abortCtl.abort(), { once: true });
    }
    const { state } = await runPluginWorkflowViaGraph(def, {
      workflowsRoot: this.opts.workflowsRoot,
      pluginId: this.opts.pluginId,
      dispatchers: this.opts.dispatchers,
      ...(this.opts.onStepComplete ? { onStepComplete: this.opts.onStepComplete } : {}),
      ...(this.opts.onAskUser ? { onAskUser: this.opts.onAskUser } : {}),
      ...(startOpts.args ? { args: startOpts.args } : {}),
      runId,
      abortSignal: abortCtl.signal,
      onEvent: (event) => {
        this.runs.set(runId, { state: structuredClone(event.state), abortCtl, def });
        this.emit(event);
      },
    });
    this.runs.set(runId, { state: structuredClone(state), abortCtl, def });
    return structuredClone(state);
  }

  async status(runId: string): Promise<WorkflowRunState | null> {
    const rec = this.runs.get(runId);
    return rec ? structuredClone(rec.state) : null;
  }

  abort(runId: string, reason?: string): void {
    const rec = this.runs.get(runId);
    if (!rec) return;
    rec.abortCtl.abort();
    if (rec.state.status === 'running') {
      rec.state.status = 'aborted';
      if (reason) rec.state.error = reason;
      rec.state.endedAt = Date.now();
      this.emit({ type: 'run-end', state: structuredClone(rec.state) });
    }
  }

  listRuns(): WorkflowRunState[] {
    return [...this.runs.values()].map(r => structuredClone(r.state));
  }

  clear(): void {
    this.runs.clear();
  }
}
