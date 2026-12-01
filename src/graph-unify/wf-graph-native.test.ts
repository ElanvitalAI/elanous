import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { setWorkflowPin } from '../workflow-runtime/pin-data.js';
import type { NodeOutput, WorkflowDefinition, WorkflowDeps } from '../workflow-runtime/types.js';
import { runWorkflowGraphNative, runWorkflowViaGraphToCompletion as runWorkflowToCompletion, workflowPrerequisites, workflowToNativeGraph } from './wf-graph-native.js';

// WF2G-EXECUTE slice 1: the same workflow, run by the compatibility executor and natively by runGraph,
// must give the same per-node results, the same skipped set and the same dispatch order. Fake deps only.

let universe = '';
beforeEach(() => {
  universe = mkdtempSync(join(tmpdir(), 'wf2g-native-'));
  setElanousConfigDir(join(universe, 'config'));
});
afterEach(() => {
  resetElanousConfigDir();
  rmSync(universe, { recursive: true, force: true });
});

const workflow = (name: string, nodes: WorkflowDefinition['nodes'], concurrency?: number): WorkflowDefinition =>
  ({ name, description: name, nodes, ...(concurrency === undefined ? {} : { concurrency }) });

type BashFake = (body: string) => { stdout: string; exitCode: number } | Promise<{ stdout: string; exitCode: number }>;

function fakeDeps(bash: BashFake = body => ({ stdout: body, exitCode: 0 })) {
  const calls: string[] = [];
  let active = 0;
  // 출처: 내부 문서 `GRAPH-SCHEDULER` §1-2 — 동시성 상한 관측은 0 에서 센다
  let maxActive = 0;
  const deps: WorkflowDeps = {
    callLLM: async () => { throw new Error('no LLM in this universe'); },
    runBash: async body => {
      calls.push(body);
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        const { stdout, exitCode } = await bash(body);
        return { stdout, stderr: '', exitCode };
      } finally { active--; }
    },
  };
  return { deps, calls, maxActive: () => maxActive };
}

const comparable = (outputs: Record<string, NodeOutput>) => Object.fromEntries(Object.entries(outputs)
  .map(([id, out]) => [id, { ok: out.ok, output: out.output, error: out.error }]).sort(([a], [b]) => String(a).localeCompare(String(b))));

async function runBoth(definition: WorkflowDefinition, bash?: BashFake) {
  const legacyDeps = fakeDeps(bash);
  const legacy = await runWorkflowToCompletion({ workflow: definition, arguments: 'arg', artifactsDir: join(universe, 'wf') }, legacyDeps.deps);
  const legacyOrder = legacy.events.flatMap(event => event.type === 'node_start' || event.type === 'node_skipped' ? [event.nodeId] : []);
  const legacySkipped = Object.fromEntries(legacy.events.flatMap(event => event.type === 'node_skipped' ? [[event.nodeId, event.reason]] : []));
  const nativeDeps = fakeDeps(bash);
  const native = await runWorkflowGraphNative({ workflow: definition, arguments: 'arg', artifactsDir: join(universe, 'graph'),
    deps: nativeDeps.deps, root: join(universe, 'graph-state') });
  return { legacy, legacyOrder, legacySkipped, legacyDeps, native, nativeDeps };
}

/** True when `order` lists every node once and never before one of its workflow prerequisites. */
function isLinearExtension(definition: WorkflowDefinition, order: readonly string[]): boolean {
  const prerequisites = workflowPrerequisites(definition);
  const seen = new Set<string>();
  for (const id of order) {
    if (seen.has(id) || !(prerequisites.get(id) ?? []).every(dep => seen.has(dep))) return false;
    seen.add(id);
  }
  return seen.size === definition.nodes.length;
}

test('(a) sequential DAG: runGraph executes the workflow nodes with identical results, data flow and order', async () => {
  const definition = workflow('seq', [
    { id: 'a', bash: 'alpha' },
    { id: 'b', bash: 'b<$a.output>', depends_on: ['a'] },
    { id: 'c', bash: 'c<$b.output>', depends_on: ['b'] },
    { id: 'gated', bash: 'never', depends_on: ['a'], when: "$a.output == 'other'" },
  ]);
  const run = await runBoth(definition);
  expect(run.legacy.ok).toBe(true);
  expect(run.native.ok).toBe(true);
  expect(run.native.state.status).toBe('done');
  expect(comparable(run.native.outputs)).toEqual(comparable(run.legacy.outputs));
  expect(run.native.outputs.c?.output).toBe('c<b<alpha>>');
  expect(run.native.skipped).toEqual(run.legacySkipped);
  expect(Object.keys(run.native.skipped)).toEqual(['gated']);
  expect(run.native.dispatchOrder).toEqual(run.legacyOrder);
  expect(run.native.state.path).toEqual([...run.legacyOrder, 'wf2g-settle', 'done']);
  expect(run.nativeDeps.calls).toEqual(run.legacyDeps.calls);
});

test('(b) on_error routing: a failing node runs its handler in both runtimes; a clean run skips it', async () => {
  const definition = workflow('route', [
    { id: 'source', bash: 'source', on_error: 'handler' },
    { id: 'handler', bash: 'handled<$source.output>' },
    { id: 'tail', bash: 'tail<$handler.output>', depends_on: ['handler'], trigger_rule: 'all_done' },
  ]);
  for (const fails of [true, false]) {
    const run = await runBoth(definition, body => ({ stdout: body, exitCode: body === 'source' && fails ? 1 : 0 }));
    expect(run.native.ok).toBe(run.legacy.ok);
    expect(comparable(run.native.outputs)).toEqual(comparable(run.legacy.outputs));
    expect(run.native.skipped).toEqual(run.legacySkipped);
    expect(run.native.dispatchOrder).toEqual(run.legacyOrder);
    expect(run.nativeDeps.calls).toEqual(run.legacyDeps.calls);
    if (fails) {
      expect(run.native.outputs.source?.ok).toBe(false);
      expect(run.native.outputs.handler?.ok).toBe(true);
      // The failed node is a failed record in the graph ledger, routed by its outcome edge to the handler.
      expect(run.native.state.nodes.find(record => record.nodeId === 'source')).toMatchObject({ ok: false });
      expect(run.native.state.path.slice(0, 2)).toEqual(['source', 'handler']);
    } else {
      expect(run.native.skipped.handler).toBe('on_error source did not fail');
    }
  }
});

test('(b) failure path: an unhandled node error (exit code or thrown) fails both runs and stops downstream work', async () => {
  const definition = workflow('boom', [
    { id: 'first', bash: 'first' },
    { id: 'broken', bash: 'broken', depends_on: ['first'] },
    { id: 'after', bash: 'after', depends_on: ['broken'] },
  ]);
  const fakes: BashFake[] = [
    body => ({ stdout: body, exitCode: body === 'broken' ? 1 : 0 }),
    body => { if (body === 'broken') throw new Error('runner exploded'); return { stdout: body, exitCode: 0 }; },
  ];
  for (const bash of fakes) {
    const run = await runBoth(definition, bash);
    expect(run.legacy.ok).toBe(false);
    expect(run.native.ok).toBe(false);
    expect(run.native.state.status).toBe('failed');
    expect(run.native.state.path).toEqual(['first', 'broken', 'failed']);
    expect(comparable(run.native.outputs)).toEqual(comparable(run.legacy.outputs));
    expect(run.native.dispatchOrder).toEqual(run.legacyOrder);
    expect(run.nativeDeps.calls).not.toContain('after');
    expect(run.legacyDeps.calls).not.toContain('after');
  }
});

test('(c) concurrency > 1: dependency levels fan out under runGraph with the same results and a valid order', async () => {
  const definition = workflow('fan', [
    { id: 'root', bash: 'root' },
    { id: 'left', bash: 'L<$root.output>', depends_on: ['root'] },
    { id: 'middle', bash: 'M<$root.output>', depends_on: ['root'] },
    { id: 'right', bash: 'R<$root.output>', depends_on: ['root'] },
    { id: 'join', bash: 'J<$left.output|$middle.output|$right.output>', depends_on: ['left', 'middle', 'right'] },
    { id: 'tail', bash: 'T<$join.output|$left.output>', depends_on: ['join'] },
  // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8; 2 < fan width 3 exercises the bound.
  ], 2);
  const lowered = workflowToNativeGraph(definition);
  expect(lowered.ok).toBe(true);
  if (!lowered.ok) return;
  expect(lowered.graph.levels).toEqual([['root'], ['left', 'middle', 'right'], ['join'], ['tail']]);
  expect(lowered.graph.template.maxParallelNodes).toBe(definition.concurrency);

  const run = await runBoth(definition);
  expect(run.legacy.ok).toBe(true);
  expect(run.native.ok).toBe(true);
  expect(comparable(run.native.outputs)).toEqual(comparable(run.legacy.outputs));
  expect(run.native.outputs.tail?.output).toBe('T<J<L<root>|M<root>|R<root>>|L<root>>');
  // Order equivalence for concurrent runs, precisely: both dispatch orders are permutations of the same node set and
  // linear extensions of the prerequisite relation (depends_on + on_error source → handler); the native order is
  // additionally the level sequence (each consecutive block = one dependency level, as a set).
  expect([...run.native.dispatchOrder].sort()).toEqual([...run.legacyOrder].sort());
  expect(isLinearExtension(definition, run.legacyOrder)).toBe(true);
  expect(isLinearExtension(definition, run.native.dispatchOrder)).toBe(true);
  let cursor = 0;
  for (const level of lowered.graph.levels) {
    expect([...run.native.dispatchOrder.slice(cursor, cursor + level.length)].sort()).toEqual([...level].sort());
    cursor += level.length;
  }
  // The middle level really ran as runGraph fan-out branches, bounded by the workflow's concurrency.
  const fanout = Object.values(run.native.state.fanOuts ?? {}).find(entry => Object.hasOwn(entry.branches, 'middle'));
  expect(Object.keys(fanout?.branches ?? {}).sort()).toEqual(['left', 'middle', 'right']);
  expect(Object.values(fanout?.branches ?? {}).every(branch => branch.status === 'done')).toBe(true);
  expect(run.nativeDeps.maxActive()).toBeLessThanOrEqual(definition.concurrency!);
  expect(run.legacyDeps.maxActive()).toBeLessThanOrEqual(definition.concurrency!);
});

test('(c) concurrency > 1 with on_error: a handled branch failure does not fail the fan-out barrier', async () => {
  const definition = workflow('fan-route', [
    { id: 'left', bash: 'left', on_error: 'recover' },
    { id: 'right', bash: 'right' },
    { id: 'recover', bash: 'recover<$left.output>' },
    { id: 'tail', bash: 'tail<$right.output>', depends_on: ['right'] },
  // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 (fan width 2).
  ], 2);
  const run = await runBoth(definition, body => ({ stdout: body, exitCode: body === 'left' ? 1 : 0 }));
  expect(run.legacy.ok).toBe(true);
  expect(run.native.ok).toBe(true);
  expect(comparable(run.native.outputs)).toEqual(comparable(run.legacy.outputs));
  expect(run.native.outputs.left?.ok).toBe(false);
  expect(run.native.outputs.recover?.ok).toBe(true);
  expect(isLinearExtension(definition, run.native.dispatchOrder)).toBe(true);
  expect(isLinearExtension(definition, run.legacyOrder)).toBe(true);
});

test('(d) pin: a pinned node output replaces execution in both runtimes and flows downstream', async () => {
  const definition = workflow('pinned', [
    { id: 'a', bash: 'do-not-run' },
    { id: 'b', bash: 'got<$a.output>', depends_on: ['a'] },
  ]);
  expect(setWorkflowPin(definition.name, 'a', 'frozen').ok).toBe(true);
  for (const concurrent of [false, true]) {
    // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 (serial and concurrent paths).
    const run = await runBoth(concurrent ? { ...definition, concurrency: 2 } : definition);
    expect(run.legacy.ok).toBe(true);
    expect(run.native.ok).toBe(true);
    expect(comparable(run.native.outputs)).toEqual(comparable(run.legacy.outputs));
    expect(run.native.outputs.a?.output).toBe('frozen');
    expect(run.native.outputs.b?.output).toBe('got<frozen>');
    expect(run.nativeDeps.calls).toEqual(['got<frozen>']);
    expect(run.legacyDeps.calls).toEqual(['got<frozen>']);
    expect(run.native.dispatchOrder).toEqual(run.legacyOrder);
  }
});

test('lowering rejects ids that collide with the native graph scaffolding', () => {
  expect(workflowToNativeGraph(workflow('clash', [{ id: 'done', bash: 'x' }]))).toEqual({ ok: false, reason: 'reserved node id: done' });
  expect(workflowToNativeGraph(workflow('clash', [{ id: 'wf2g-settle', bash: 'x' }])).ok).toBe(false);
});
