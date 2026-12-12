// WORKER-UNIFY-V2 core · TA driver — a TA graph run (src/orchestrate/ta-worker.ts runTaWorker · ELS-ORCH-TA-WORKER) as a
// fleet worker. spawn starts the run in the background and answers at once; node lifecycle events of THIS run become
// contract `tool` events; the TA result envelope becomes the contract `result`; stop aborts the run (graph runner signal).
// A graph's nodes may be Pod harness jobs — the fleet sees the run, the graph owns its nodes.
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentEventEmitter } from '../agent-events/emit.js';
import type { MessageEnvelope as MsgEnvelope } from '../msg/msg-store.js';
import type { GraphNodeLifecycleEvent, GraphRunOptions } from '../graph-runner/runner-types.js';
import { fleetOrganWorkdir, type FleetOrganWorkdir } from './fleet-organ-workdir.js';
import type { FleetDriver } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
import type { WorkerOwnEvent } from './contract.js';

export interface TaFleetDriverOpts {
  /** Run one TA envelope (default: runTaWorker). */
  readonly runTa?: typeof import('../orchestrate/ta-worker.js').runTaWorker;
  /** Node lifecycle subscription (default: the graph runner's in-process hook). */
  readonly onLifecycle?: (listener: (event: GraphNodeLifecycleEvent) => void) => () => void;
  /** Graph runner options every run gets (test universe: its state root and capability providers). */
  readonly runOptions?: GraphRunOptions;
  /** els child-tab emitter for the ⎔ run tab (default: the process emitter; null = no tab). */
  readonly emitter?: AgentEventEmitter | null;
  /** Where the result envelope goes besides the fleet (e.g. the coordinator's mailbox). */
  readonly postResult?: (envelope: MsgEnvelope) => Promise<unknown> | unknown;
}

interface Run {
  readonly abort: AbortController;
  readonly workdir?: FleetOrganWorkdir;
  completion?: Promise<void>;
  done: boolean;
  result: { ok: boolean; summary: string } | null;
  stopReason: string | null;
}

export function createTaFleetDriver(opts: TaFleetDriverOpts = {}): FleetDriver {
  const runs = new Map<string, Run>();
  return {
    id: 'ta',

    async spawn(input, _policy, emit, fleetPolicy) {
      const params = input.params ?? {};
      const graphPath = typeof params.graph === 'string' && params.graph.trim() ? params.graph : null;
      if (!graphPath) throw new Error('a TA run needs params.graph (the graph YAML path)');
      if (!input.cellId) throw new Error('a TA run needs cellId (its result envelope names the cell)');
      const extraInput = params.input && typeof params.input === 'object' ? (params.input as Record<string, unknown>) : {};
      const mergedInput = { ...extraInput, ...(input.goal ? { goal: input.goal } : {}) };
      if (typeof mergedInput.goal === 'string') {
        mergedInput.goal = buildWorkerBrief({ ...input, goal: mergedInput.goal }, resolveBriefPolicy(fleetPolicy));
      }
      const runTa = opts.runTa ?? (await import('../orchestrate/ta-worker.js')).runTaWorker;
      const onLifecycle = opts.onLifecycle ?? (await import('../graph-runner/runner.js')).onGraphNodeLifecycle;
      const runId = typeof params.runId === 'string' && params.runId ? params.runId : randomUUID();
      const workdir = fleetOrganWorkdir(params.workdir, `ta-${randomUUID()}`);
      const run: Run = { ...(workdir ? { workdir } : {}), abort: new AbortController(), done: false, result: null, stopReason: null };
      runs.set(runId, run);
      const off = onLifecycle((event) => {
        if (event.runId !== runId || (event.phase !== 'start' && event.phase !== 'end')) return;
        const tool: WorkerOwnEvent = event.phase === 'start'
          ? { kind: 'tool', name: event.nodeId, phase: 'start' }
          : { kind: 'tool', name: event.nodeId, phase: 'end', ok: event.outcome !== 'fail', ...(event.reason ? { summary: event.reason } : {}) };
        emit(tool);
      });
      run.completion = runTa({
        correlationId: typeof params.correlationId === 'string' && params.correlationId ? params.correlationId : randomUUID(),
        from: input.owner,
        cellId: input.cellId,
        graphPath: workdir ? resolve(workdir.contract.repo ?? workdir.cwd, graphPath) : graphPath,
        ...(workdir ? { cwd: workdir.cwd } : {}),
        runId,
        input: mergedInput,
        ...(input.parent ? { parent: input.parent } : {}),
        runOptions: { ...opts.runOptions, ...(workdir ? { workdir: workdir.contract } : {}), signal: run.abort.signal },
      }, {
        ...(opts.emitter !== undefined ? { emitter: opts.emitter } : {}),
        ...(opts.postResult ? { postResult: opts.postResult } : {}),
      }).then((r) => {
        const ok = r.status === 'done' && !run.stopReason;
        const summary = run.stopReason ? `stopped: ${run.stopReason} (run ${r.status})` : (r.reply.result?.summary ?? `run ${r.status}`);
        run.result = { ok, summary };
      }, (error: unknown) => {
        run.result = { ok: false, summary: `TA run error: ${error instanceof Error ? error.message : String(error)}` };
      }).finally(() => {
        off();
        run.done = true;
        emit({ kind: 'result', ok: run.result!.ok, summary: run.result!.summary });
      });
      return { ref: runId, registryId: `ta:${runId}`, adopt: false };
    },

    async collect(runId) {
      const run = runs.get(runId);
      if (!run) throw new Error(`TA run ${runId} is not in this process (its result envelope is in the coordinator's mailbox)`);
      return run.result ? { result: run.result } : {};
    },

    async cleanup(runId) {
      const run = runs.get(runId);
      if (run && !run.done && run.workdir) {
        return { salvaged: [], removed: [], left: [{ path: run.workdir.cwd, reason: 'TA run is still exiting' }] };
      }
      return run?.workdir?.cleanup() ?? { salvaged: [], removed: [], left: [] };
    },

    async stop(runId, reason) {
      const run = runs.get(runId);
      if (!run) throw new Error(`TA run ${runId} is not in this process`);
      if (run.done) return `TA run ${runId} already ended`;
      run.stopReason = reason;
      run.abort.abort(new Error(reason));
      if (run.workdir) await run.completion;
      return `TA run ${runId} aborted: ${reason}`;
    },
  };
}
