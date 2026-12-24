// WEAVE-CHILD-RUNS — exercise the shipped workflow-to-graph iteration path against a fake shell.
import { join } from 'node:path';
import { executeIterationNode } from '../../../workflow-runtime/nodes/iteration.js';
import { runWorkflowGraphNative } from '../../../graph-unify/wf-graph-native.js';
import { readGraphRun } from '../../../graph-runner/runner.js';
import { ITERATION_ITEM_UNIT } from '../../../graph-unify/wf-iteration-map.js';
import type { IterationNode, WorkflowDeps } from '../../../workflow-runtime/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-CHILD-RUNS',
  title: 'Child runs collect independently within the concurrency limit',
  async run(ctx) {
    const node: IterationNode = { id: 'loop', iteration: { items: '["red","green","blue"]', body: 'work $index:$item', max_parallel: 2 } };
    const originalCalls: string[] = [];
    const originalDeps: WorkflowDeps = {
      callLLM: async () => { throw new Error('unexpected LLM'); },
      runBash: async body => { originalCalls.push(body); return { stdout: body, stderr: '', exitCode: 0 }; },
    };
    const original = await executeIterationNode(node, { arguments: '', artifactsDir: join(ctx.universeRoot, 'old'), outputs: {}, resolvedProvider: undefined, resolvedModel: undefined, toolPolicy: {} }, originalDeps);
    const calls: string[] = [];
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let third!: () => void;
    const thirdStarted = new Promise<void>(resolve => { third = resolve; });
    const deps: WorkflowDeps = {
      callLLM: originalDeps.callLLM,
      runBash: async body => {
        calls.push(body); active++; peak = Math.max(peak, active);
        try {
          if (body === 'work 0:red') await gate;
          if (body === 'work 2:blue') third();
          return { stdout: body, stderr: '', exitCode: 0 };
        } finally { active--; }
      },
    };
    const pending = runWorkflowGraphNative({ workflow: { name: 'weave-child-evidence', description: 'iteration evidence', nodes: [node] }, arguments: '', artifactsDir: join(ctx.universeRoot, 'artifacts'), deps, root: join(ctx.universeRoot, 'state') });
    const lateIndependent = await Promise.race([thirdStarted.then(() => true), new Promise<false>(resolve => setTimeout(() => resolve(false), 5000))]);
    release();
    const { state, graph } = await pending;
    const record = state.nodes.find(row => row.nodeId === graph.iterationMaps.loop?.map);
    const evidence = record ? JSON.parse(String(record.output)) : undefined;
    const bodies = ['work 0:red', 'work 1:green', 'work 2:blue'];
    const children: Array<{ childRunId: string; status: string; result?: { stdout?: string } }> = evidence?.evidence?.children ?? [];
    const statuses = children.map(child => child.status);
    const results = children.map(child => child.result?.stdout);
    const childInputs = children.map(child => {
      if (child.status === 'cancelled' || child.status === 'filtered') return null;
      const childState = readGraphRun(ITERATION_ITEM_UNIT, child.childRunId, join(ctx.universeRoot, 'state'));
      return (childState.input as { iteration?: { body?: string } })?.iteration?.body;
    });
    ctx.recorder.event('weave-child-runs', { originalCalls, calls, childInputs, peak, lateIndependent, statuses, results });
    if (!original.ok || !same(originalCalls, bodies) || !same([...calls].sort(), [...bodies].sort()) || !same(childInputs, bodies)) return simWorldFailure('old form inputs differ', JSON.stringify({ originalCalls, calls, childInputs }));
    if (peak !== 2 || new Set(children.map(child => child.childRunId)).size !== 3 || !same(statuses, ['done', 'done', 'done']) || !same(results, bodies)) return simWorldFailure('child results or limit differ', JSON.stringify({ peak, statuses, results }));
    if (!lateIndependent) return simWorldFailure('late child held finished children', JSON.stringify({ calls }));
    return { ok: true };
  },
}];
