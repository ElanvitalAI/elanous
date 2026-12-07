import { isDeepStrictEqual } from 'node:util';
import { createAgentEventEmitter } from '../../../agent-events/emit.js';
import type { AgentEvent } from '../../../agent-events/protocol.js';
import type { GraphNodeProgressNotice, GraphRunIdleWake } from '../../../graph-runner/runner.js';
import type { GraphNodeLifecycleEvent } from '../../../graph-runner/runner-types.js';
import type { MessageEnvelope } from '../../../msg/msg-store.js';
import { runTaWorker, type TaGraphEventSources } from '../../../orchestrate/ta-worker.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'ELS-ORCH-TA-WORKER-FU-FB9D42F5';

function eventSource<T>() {
  const listeners = new Set<(event: T) => void>();
  return {
    subscribe(listener: (event: T) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit(event: T) {
      for (const listener of listeners) listener(event);
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'W-TA-WORKER-FAILURE',
  title: 'TA failure closes the active node and graph before posting one correlated failure receipt',
  async run(ctx) {
    const lifecycle = eventSource<GraphNodeLifecycleEvent>();
    const progress = eventSource<GraphNodeProgressNotice>();
    const wake = eventSource<GraphRunIdleWake>();
    const sources: TaGraphEventSources = {
      onLifecycle: lifecycle.subscribe,
      onProgress: progress.subscribe,
      onRunEnd: wake.subscribe,
    };
    const observed: Array<AgentEvent | MessageEnvelope> = [];
    const emitter = createAgentEventEmitter({
      ws: 'sim-worker',
      socketPath: 'sim-ta-events',
      now: () => ctx.seed,
      async send(_socketPath, frame) {
        observed.push(frame.event);
        return { exitCode: 0, message: '' };
      },
    });

    const runId = `ta-run-${ctx.seed}`;
    const graphId = 'ta-check';
    const nodeId = 'check';
    const correlationId = `task-${ctx.seed}`;
    const result = await runTaWorker({
      from: 'sim-coordinator',
      to: 'sim-ta',
      correlationId,
      cellId: CELL,
      graphPath: 'ta-check.yaml',
      runId,
      parent: 'coordinator-task',
    }, {
      emitter,
      sources,
      async runGraph() {
        const at = new Date(ctx.seed).toISOString();
        lifecycle.emit({
          kind: 'node.lifecycle', source: 'graph-runner', eventId: 'check-start', seq: 1,
          phase: 'start', graphId, runId, nodeId, attempt: 1, visit: 1, dryRun: false, at,
          data: { phase: 'start', visit: 1, dryRun: false, at },
        });
        // Neither wake may close the active node. The actual failed wake arrives without a node-end event.
        wake.emit({ graphId, runId: 'other-run', status: 'done', dryRun: false });
        wake.emit({ graphId, runId, status: 'done', dryRun: true });
        wake.emit({ graphId, runId, status: 'failed', dryRun: false });
        return {
          graphId, runId, status: 'failed', path: [nodeId], nodes: [],
          executed: 0, dryRun: false, statePath: 'sim-run-state.json',
        };
      },
      postResult(receipt) { observed.push(receipt); },
    });

    const graph = `graph:${runId}`;
    const node = `graph:${runId}:n:check:1`;
    const readable = observed.map((item) => item.kind === 'receipt' ? {
      kind: item.kind, from: item.from, to: item.to, correlationId: item.correlationId,
      refs: item.refs, result: item.result,
    } : item);
    const expected = [
      { kind: 'child', action: 'start', id: graph, source: 'graph', label: `ta-check · ${runId.slice(0, 8)}`, parent: 'coordinator-task' },
      { kind: 'child', action: 'start', id: node, source: 'graph-node', label: 'check', parent: graph },
      { kind: 'child', action: 'end', id: node, ok: false, summary: 'failed' },
      { kind: 'child', action: 'end', id: graph, ok: false, summary: 'failed' },
      {
        kind: 'receipt', from: 'SIM-TA', to: 'SIM-COORDINATOR', correlationId,
        refs: [`cell:${CELL}`, `run:${runId}`, 'graph:ta-check'],
        result: { state: 'failed', summary: 'TA graph ta-check finished with status=failed' },
      },
    ];

    ctx.recorder.event('ta-worker:failure', { cell: CELL, status: result.status, posted: result.posted, observed: readable });
    if (result.status !== 'failed' || !result.posted || !isDeepStrictEqual(readable, expected)) {
      return {
        ok: false,
        reason: 'TA failure lifecycle or receipt mismatch',
        diff: JSON.stringify({ expected, observed: readable, status: result.status, posted: result.posted }),
      };
    }
    return { ok: true };
  },
}];
