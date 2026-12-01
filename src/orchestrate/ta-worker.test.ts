import { describe, expect, test } from 'bun:test';
import type { AgentEventEmitter } from '../agent-events/emit.js';
import type { GraphNodeProgressNotice, GraphRunIdleWake } from '../graph-runner/runner.js';
import type { GraphNodeLifecycleEvent, GraphRunState } from '../graph-runner/runner-types.js';
import {
  buildTaResultEnvelope,
  buildTaWorkEnvelope,
  runTaWorker,
  wireTaGraphEvents,
  type TaGraphEventSources,
} from './ta-worker.js';

describe('TA graph worker event bridge', () => {
  test('demo act 2 declares one TA worker and a correlated result envelope', () => {
    const task = buildTaWorkEnvelope({
      cellId: 'DEMO-ACT2-TA-REPORT',
      correlationId: 'demo-act2-ta-report',
      graphId: 'demo-act2-report',
      graphPath: 'graphs/demo/ta-report.yaml',
      parent: 'demo-act-2',
      doneWhen: 'build → test → deploy TA graph nodes complete and return a result envelope',
    });
    expect(task.cellId).toBe('DEMO-ACT2-TA-REPORT');
    expect(task.correlationId).toBe('demo-act2-ta-report');
    expect(task.parent).toBe('demo-act-2');
    expect(task.to).toBe('TA');

    const reply = buildTaResultEnvelope({ envelope: task, runId: 'run-12345678', graphId: 'ta-report', state: 'done', summary: 'build, test, deploy complete' });
    expect(reply.correlationId).toBe('demo-act2-ta-report');
    expect(reply.to).toBe('OP');
    expect(reply.kind).toBe('receipt');
    expect(reply.result).toEqual({ state: 'done', summary: 'build, test, deploy complete' });
    expect(reply.refs).toContain('cell:DEMO-ACT2-TA-REPORT');
    expect(reply.refs).toContain('run:run-12345678');
  });

  test('forwards only its run as one graph child with nested node children and result-ready lifecycle', () => {
    let lifecycle: ((event: GraphNodeLifecycleEvent) => void) | undefined;
    let progress: ((event: GraphNodeProgressNotice) => void) | undefined;
    let runEnd: ((event: GraphRunIdleWake) => void) | undefined;
    const sources: TaGraphEventSources = {
      onLifecycle(listener) { lifecycle = listener; return () => { lifecycle = undefined; }; },
      onProgress(listener) { progress = listener; return () => { progress = undefined; }; },
      onRunEnd(listener) { runEnd = listener; return () => { runEnd = undefined; }; },
    };
    const emitted: Array<{ type: string; args: unknown[] }> = [];
    const emitter = {
      child: {
        start: (...args: unknown[]) => emitted.push({ type: 'start', args }),
        progress: (...args: unknown[]) => emitted.push({ type: 'progress', args }),
        status: (...args: unknown[]) => emitted.push({ type: 'status', args }),
        end: (...args: unknown[]) => emitted.push({ type: 'end', args }),
      },
      flush: async () => undefined,
    } as unknown as AgentEventEmitter;
    const wire = wireTaGraphEvents({ emitter, runId: 'run-abc', parent: 'work-envelope-1', sources });
    const base = { dryRun: false, runId: 'run-abc', graphId: 'ta-report', nodeId: 'build', visit: 1 };
    lifecycle?.({ ...base, phase: 'start' } as GraphNodeLifecycleEvent);
    progress?.({
      dryRun: false, runId: 'other-run', graphId: 'other', nodeId: 'build', visit: 1, at: '2026-12-01T00:00:00Z',
      progress: { nodeId: 'build', phase: 'verify', note: 'ignore' },
    });
    progress?.({
      dryRun: false, runId: 'run-abc', graphId: 'ta-report', nodeId: 'build', visit: 1, at: '2026-12-01T00:00:01Z',
      progress: { nodeId: 'build', phase: 'test', round: 1, target: 'ta-worker.test.ts', result: { pass: 2, fail: 0 }, note: 'compile' },
    });
    lifecycle?.({ ...base, phase: 'end', outcome: 'ok' } as GraphNodeLifecycleEvent);
    runEnd?.({ dryRun: false, runId: 'other-run', status: 'done' } as GraphRunIdleWake);
    runEnd?.({ dryRun: false, runId: 'run-abc', status: 'done' } as GraphRunIdleWake);
    expect(wire.started()).toBe(true);
    expect(wire.ended()).toBe(true);
    expect(emitted.filter((event) => event.type === 'start')).toHaveLength(2);
    expect(emitted.filter((event) => event.type === 'progress')).toHaveLength(1);
    expect(emitted.filter((event) => event.type === 'end')).toHaveLength(2);
    expect(emitted[0]?.args[0]).toMatchObject({ id: 'graph:run-abc', source: 'graph', parent: 'work-envelope-1' });
    expect(emitted[1]?.args[0]).toMatchObject({ id: 'graph:run-abc:n:build:1', source: 'graph-node', parent: 'graph:run-abc' });
    wire.dispose();
  });

  test('runs the graph from a task envelope and posts one validated result envelope', async () => {
    let lifecycle: ((event: GraphNodeLifecycleEvent) => void) | undefined;
    let progress: ((event: GraphNodeProgressNotice) => void) | undefined;
    let runEnd: ((event: GraphRunIdleWake) => void) | undefined;
    const sources: TaGraphEventSources = {
      onLifecycle(listener) { lifecycle = listener; return () => { lifecycle = undefined; }; },
      onProgress(listener) { progress = listener; return () => { progress = undefined; }; },
      onRunEnd(listener) { runEnd = listener; return () => { runEnd = undefined; }; },
    };
    const emitted: string[] = [];
    const emitter = {
      child: {
        start: (input: { id: string }) => emitted.push(`start:${input.id}`),
        progress: (id: string) => emitted.push(`progress:${id}`),
        status: (id: string) => emitted.push(`status:${id}`),
        end: (id: string) => emitted.push(`end:${id}`),
      },
      flush: async () => undefined,
    } as unknown as AgentEventEmitter;
    let posted: unknown;
    let calledPath = '';
    const result = await runTaWorker({
      correlationId: 'corr-7', from: 'OP', cellId: 'CELL-7', graphPath: 'graphs/demo/ta-report.yaml', runId: 'run-7', parent: 'task-7',
    }, {
      emitter,
      sources,
      runGraph: async (graphPath, options) => {
        calledPath = graphPath;
        expect(options?.runId).toBe('run-7');
        expect(options?.input).toMatchObject({ correlationId: 'corr-7', cellId: 'CELL-7' });
        const common = { dryRun: false, runId: 'run-7', graphId: 'ta-report', nodeId: 'build', visit: 1 };
        lifecycle?.({ ...common, phase: 'start' } as GraphNodeLifecycleEvent);
        lifecycle?.({ ...common, phase: 'end', outcome: 'ok' } as GraphNodeLifecycleEvent);
        runEnd?.({ dryRun: false, runId: 'run-7', status: 'done' } as GraphRunIdleWake);
        return { graphId: 'ta-report', runId: 'run-7', status: 'done' } as GraphRunState;
      },
      postResult: (envelope) => { posted = envelope; },
    });
    expect(calledPath).toBe('graphs/demo/ta-report.yaml');
    expect(result.status).toBe('done');
    expect(result.posted).toBe(true);
    expect(result.reply.correlationId).toBe('corr-7');
    expect(result.reply.to).toBe('OP');
    expect(posted).toEqual(result.reply);
    expect(emitted).toContain('start:graph:run-7');
    expect(emitted).toContain('start:graph:run-7:n:build:1');
    expect(emitted).toContain('end:graph:run-7');
  });
});
