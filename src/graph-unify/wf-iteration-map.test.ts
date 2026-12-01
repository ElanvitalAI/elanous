// GRAPH-MAP-GENERAL — workflow `iteration` lowers to a graph `map` that runGraph executes; map fail_fast; v2 fail_fast.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { executeMapChildRuns, parseMapChildRunsSpec } from '../graph-runner/map-child-runs.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { executeIterationNode } from '../workflow-runtime/nodes/iteration.js';
import { setWorkflowPin } from '../workflow-runtime/pin-data.js';
import { validateWorkflow } from '../workflow-runtime/schema.js';
import type { DagNode, IterationNode, NodeOutput, WorkflowDefinition, WorkflowDeps } from '../workflow-runtime/types.js';
import { nativeWorkflowGraphYaml, runWorkflowGraphNative, runWorkflowViaGraphToCompletion, workflowToNativeGraph } from './wf-graph-native.js';
import { collectIterationMapOutput, iterationItemUnitYaml, iterationMapIds, ITERATION_ITEM_UNIT } from './wf-iteration-map.js';

const LOOP = 'loop';
const AFTER = 'after';
// 출처: GRAPH-MAP-GENERAL — 병렬 창 관측값(3 개 동시)
const parallelWindow = 3;

let universe = '';
beforeEach(() => {
  universe = mkdtempSync(join(tmpdir(), 'wf-iter-map-'));
  setElanousConfigDir(join(universe, 'config'));
});
afterEach(() => {
  resetElanousConfigDir();
  rmSync(universe, { recursive: true, force: true });
});

const workflow = (nodes: DagNode[], concurrency?: number): WorkflowDefinition =>
  ({ name: 'iter-map', description: 'iter-map', nodes, ...(concurrency === undefined ? {} : { concurrency }) });
const loopNode = (items: string, body: string, maxParallel?: number, extra: Partial<IterationNode> = {}): DagNode =>
  ({ id: LOOP, iteration: { items, body, ...(maxParallel === undefined ? {} : { max_parallel: maxParallel }) }, ...extra }) as DagNode;

function fakeDeps(fail?: { body: string; exitCode?: number; throws?: string }) {
  const calls: string[] = [];
  let active = 0;
  // 출처: 동시 실행 관측은 0 에서 센다
  let peak = 0;
  const deps: WorkflowDeps = {
    callLLM: async () => { throw new Error('no LLM'); },
    runBash: async body => {
      calls.push(body);
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        if (fail && body === fail.body) {
          if (fail.throws) throw new Error(fail.throws);
          return { stdout: '', stderr: 'boom', exitCode: fail.exitCode ?? 1 };
        }
        return { stdout: `out:${body}`, stderr: '', exitCode: 0 };
      } finally { active -= 1; }
    },
  };
  return { deps, calls, peak: () => peak };
}

async function original(node: DagNode, deps: WorkflowDeps): Promise<NodeOutput> {
  return executeIterationNode(node as IterationNode, { arguments: '', artifactsDir: universe, outputs: {}, resolvedProvider: undefined,
    resolvedModel: undefined, toolPolicy: {} }, deps);
}
const comparable = (out: NodeOutput | undefined) => ({ ok: out?.ok, output: out?.output, error: out?.error });

describe('lowering shape', () => {
  test('a serial iteration becomes prep → call: map (child runs · max_parallel 1 · fail_fast) → collect, and the YAML parses', () => {
    const lowered = workflowToNativeGraph(workflow([loopNode('["a","b"]', 'echo $item'), { id: AFTER, bash: 'echo done', depends_on: [LOOP] } as DagNode]));
    expect(lowered.ok).toBe(true);
    if (!lowered.ok) return;
    const ids = iterationMapIds(LOOP);
    expect(lowered.graph.iterationMaps).toEqual({ [LOOP]: ids });
    const template = lowered.graph.template;
    expect(template.entryNode).toBe(ids.prep);
    const mapNode = template.nodes.find(node => node.nodeId === ids.map)!;
    expect(mapNode.kind).toBe('subgraph');
    expect(mapNode.call).toBe(`${ITERATION_ITEM_UNIT}@^1`);
    expect(parseMapChildRunsSpec(mapNode.input)).toEqual({
      over: `$${ids.prep}.result`, as: 'iteration', maxParallel: 1, failFast: true, call: `${ITERATION_ITEM_UNIT}@^1`,
    });
    expect(template.edges.find(edge => edge.from === ids.map)?.map).toEqual({ done: LOOP, failed: LOOP });
    // collect keeps the workflow node id, so on_error / downstream routing is unchanged
    expect(template.edges.find(edge => edge.from === LOOP)?.map).toEqual({ ok: AFTER, skipped: AFTER, fail: 'failed' });
    const parsed = parseGraphTemplateYaml(nativeWorkflowGraphYaml(template), 'wf2g.yaml');
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.nodes.find(node => node.nodeId === ids.map)?.budget).toEqual({ innerSteps: 2 });
    expect(parseGraphTemplateYaml(iterationItemUnitYaml(), 'unit.yaml').errors).toEqual([]);
  });

  test('iteration.max_parallel sets the map window; an iteration sharing a fan-out level keeps the v1 body', () => {
    const windowed = workflowToNativeGraph(workflow([loopNode('["a"]', 'echo $item', parallelWindow)]));
    expect(windowed.ok && parseMapChildRunsSpec(windowed.graph.template.nodes.find(node => node.nodeId === iterationMapIds(LOOP).map)?.input)?.maxParallel)
      .toBe(parallelWindow);
    const fanned = workflowToNativeGraph(workflow([loopNode('["a"]', 'echo $item'), { id: AFTER, bash: 'echo x' } as DagNode], 2));
    expect(fanned.ok && fanned.graph.iterationMaps).toEqual({});
  });

  test('schema accepts a positive iteration.max_parallel and rejects 0 / non-integers', () => {
    const check = (maxParallel: unknown) => validateWorkflow({ name: 'w', description: 'd',
      nodes: [{ id: LOOP, iteration: { items: '[]', body: 'echo', max_parallel: maxParallel } }] });
    expect(check(1).ok).toBe(true);
    expect(check(4).ok).toBe(true);
    for (const bad of [0, -1, 1.5, '2']) expect(check(bad).issues.some(issue => issue.path.endsWith('iteration.max_parallel'))).toBe(true);
  });
});

describe('runGraph executes the lowered map like the v1 executor', () => {
  test('sequential (default window): same output, same call order, never overlapping, one child run per item', async () => {
    const node = loopNode('["red","green","blue"]', 'echo $index:$item');
    const base = fakeDeps();
    const want = await original(node, base.deps);
    const lowered = fakeDeps();
    const run = await runWorkflowGraphNative({ workflow: workflow([node]), arguments: '', artifactsDir: join(universe, 'a'),
      deps: lowered.deps, root: join(universe, 'state') });
    expect(run.ok).toBe(true);
    expect(comparable(run.outputs[LOOP])).toEqual(comparable(want));
    expect(run.outputs[LOOP]?.output).toEqual(['out:echo 0:red', 'out:echo 1:green', 'out:echo 2:blue']);
    expect(lowered.calls).toEqual(base.calls);
    expect(lowered.peak()).toBe(1);
    const mapRecord = run.state.nodes.find(record => record.nodeId === iterationMapIds(LOOP).map)!;
    const evidence = (JSON.parse(String(mapRecord.output)) as { evidence: { launchedCount: number; maxConcurrentObserved: number } }).evidence;
    expect(evidence.launchedCount).toBe(3);
    expect(evidence.maxConcurrentObserved).toBe(1);
    expect(run.state.unitCalls?.map(call => call.unit)).toEqual([ITERATION_ITEM_UNIT, ITERATION_ITEM_UNIT, ITERATION_ITEM_UNIT]);
  });

  test('a parallel window keeps index order in the output whatever the completion order', async () => {
    const items = JSON.stringify(Array.from({ length: 7 }, (_unused, index) => `i${index}`));
    const node = loopNode(items, 'work $item', parallelWindow);
    const want = await original(node, fakeDeps().deps);
    const lowered = fakeDeps();
    const run = await runWorkflowGraphNative({ workflow: workflow([node]), arguments: '', artifactsDir: join(universe, 'a'),
      deps: lowered.deps, root: join(universe, 'state') });
    expect(comparable(run.outputs[LOOP])).toEqual(comparable(want));
    expect(lowered.peak()).toBeLessThanOrEqual(parallelWindow);
    const mapRecord = run.state.nodes.find(record => record.nodeId === iterationMapIds(LOOP).map)!;
    expect((JSON.parse(String(mapRecord.output)) as { evidence: { maxConcurrentObserved: number } }).evidence.maxConcurrentObserved).toBe(parallelWindow);
  });

  test('fail-fast: non-zero exit and thrown runner give the v1 output prefix + error, stop launches and fail the workflow', async () => {
    for (const fail of [{ body: 'cmd b', exitCode: 7 }, { body: 'cmd b', throws: 'runner crashed' }]) {
      const node = loopNode('["a","b","c"]', 'cmd $item');
      const want = await original(node, fakeDeps(fail).deps);
      const lowered = fakeDeps(fail);
      const after = { id: AFTER, bash: 'echo after', depends_on: [LOOP] } as DagNode;
      const run = await runWorkflowViaGraphToCompletion({ workflow: workflow([node, after]), arguments: '', artifactsDir: join(universe, 'b') }, lowered.deps);
      expect(run.ok).toBe(false);
      expect(comparable(run.outputs[LOOP])).toEqual(comparable(want));
      expect(run.outputs[LOOP]?.error).toBe(fail.throws ? 'iteration[1] failed: runner crashed' : 'iteration[1] exit 7: boom');
      expect(lowered.calls).toEqual(['cmd a', 'cmd b']);
      expect(run.outputs[AFTER]).toBeUndefined();
      const failed = run.events.find(event => event.type === 'workflow_failed');
      expect(failed && failed.type === 'workflow_failed' && failed.error).toBe(`node '${LOOP}' failed: ${want.error}`);
    }
  });

  test('events, when-skip, on_error handler and empty lists keep the workflow contract', async () => {
    const empty = await runWorkflowViaGraphToCompletion({ workflow: workflow([loopNode('[]', 'echo $item')]), arguments: '',
      artifactsDir: join(universe, 'c') }, fakeDeps().deps);
    expect(empty.ok).toBe(true);
    expect(empty.outputs[LOOP]?.output).toEqual([]);
    const start = empty.events.find(event => event.type === 'node_start');
    expect(start && start.type === 'node_start' && [start.nodeId, start.nodeType]).toEqual([LOOP, 'iteration']);

    const gate = { id: 'gate', bash: 'echo no' } as DagNode;
    const skippedDeps = fakeDeps();
    const skipped = await runWorkflowViaGraphToCompletion({ workflow: workflow([gate,
      loopNode('["a"]', 'echo $item', undefined, { depends_on: ['gate'], when: "$gate.output == 'yes'" })]),
    arguments: '', artifactsDir: join(universe, 'd') }, skippedDeps.deps);
    expect(skippedDeps.calls).toEqual(['echo no']);
    expect(skipped.ok).toBe(true);
    expect(skipped.outputs[LOOP]).toBeUndefined();
    expect(skipped.events.some(event => event.type === 'node_skipped' && event.nodeId === LOOP)).toBe(true);

    const handler = { id: 'recover', bash: 'echo recovered' } as DagNode;
    const handled = await runWorkflowViaGraphToCompletion({ workflow: workflow([loopNode('["a"]', 'cmd $item', undefined, { on_error: 'recover' }), handler]),
      arguments: '', artifactsDir: join(universe, 'e') }, fakeDeps({ body: 'cmd a', exitCode: 3 }).deps);
    expect(handled.outputs[LOOP]?.ok).toBe(false);
    expect(handled.outputs.recover?.output).toBe('out:echo recovered');
  });

  test('a pinned iteration keeps the v1 body (pin output, no item runs)', async () => {
    const definition = workflow([loopNode('["a","b"]', 'echo $item')]);
    expect(setWorkflowPin(definition.name, LOOP, 'frozen').ok).toBe(true);
    const deps = fakeDeps();
    const run = await runWorkflowViaGraphToCompletion({ workflow: definition, arguments: '', artifactsDir: join(universe, 'f') }, deps.deps);
    expect(run.outputs[LOOP]?.output).toBe('frozen');
    expect(deps.calls).toEqual([]);
  });

  test('collect folds a map execution error into a failed iteration output', () => {
    expect(collectIterationMapOutput({ outcome: 'failed', error: 'aborted' }, 0)).toEqual({
      ok: false, output: [], error: 'iteration map failed: aborted', durationMs: 0,
    });
  });
});

describe('map fail_fast (executor + graph v2 surface)', () => {
  test('max_parallel 1 + failFast walks items in index order and cancels the rest after the first failure', async () => {
    const started: number[] = [];
    const res = await executeMapChildRuns({
      spec: { over: '$input', as: 'x', maxParallel: 1, failFast: true, call: 'w@^1' },
      parentRunId: 'p', nodeId: 'm', outputs: {}, graphInput: ['a', 'b', 'c', 'd'],
      launchChild: async req => {
        started.push(req.index);
        return req.item === 'b'
          ? { childRunId: `c${req.index}`, ok: false, outcome: 'failed', error: 'nope' }
          : { childRunId: `c${req.index}`, ok: true, outcome: 'done', result: req.item };
      },
    });
    expect(started).toEqual([0, 1]);
    expect(res.ok).toBe(false);
    expect(res.children.map(child => child.status)).toEqual(['done', 'failed', 'cancelled', 'cancelled']);
    expect(res.cancelledCount).toBe(2);
    expect(res.launchedCount).toBe(2);
    expect(res.maxConcurrentObserved).toBe(1);
  });

  test('graph v2 accepts map.fail_fast on a call: map (max_parallel 1) and rejects it elsewhere or non-boolean', () => {
    const doc = (map: string, head = 'call: worker-unit@^1\n    budget: { inner_steps: 4 }') => `apiVersion: elanous.dev/graph/v2
graph: { id: ff, version: 1.0.0, layer: flow, purpose: fail fast }
entry: workers
nodes:
  - id: workers
    ${head}
    map: ${map}
edges:
  - { from: workers, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`;
    const ok = lowerGraphV2(doc('{ over: $input.items, as: x, max_parallel: 1, fail_fast: true }'));
    expect(ok.errors).toEqual([]);
    expect(parseMapChildRunsSpec(ok.template!.nodes.find(node => node.nodeId === 'workers')!.input)).toEqual({
      over: '$input.items', as: 'x', maxParallel: 1, call: 'worker-unit@^1', failFast: true,
    });
    expect(lowerGraphV2(doc('{ over: $input.items, as: x, fail_fast: yes-please }')).errors.some(e => e.path.endsWith('/map'))).toBe(true);
    expect(lowerGraphV2(doc('{ over: $input.items, as: x, max_parallel: 2, fail_fast: true }', 'type: observe')).errors.some(e => e.path.endsWith('/map')))
      .toBe(true);
  });
});
