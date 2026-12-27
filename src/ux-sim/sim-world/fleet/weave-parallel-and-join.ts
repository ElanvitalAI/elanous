import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import type { SimWorldScenario } from '../types.js';

const graph = `apiVersion: elanous.dev/graph/v2
graph: { id: parallel-scene, version: 1.0.0, layer: flow, purpose: parallel scene }
entry: start
terminal: [done, failed]
nodes:
  - { id: start, type: gate }
  - { id: a, type: agent, recipe: 'handler:a' }
  - { id: b, type: agent, recipe: 'handler:b' }
  - { id: joined, type: gate }
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
  - { from: start, on: outcome, branches: { ok: [a, b] }, join: joined }
  - { from: joined, on: outcome, map: { ok: done, fail: failed } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PARALLEL-AND-JOIN', title: 'Parallel branches meet at a failure-aware join',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'parallel'); mkdirSync(root, { recursive: true });
    const publicGraph = graph.replace(/type: agent, recipe: 'handler:([ab])'/g, "type: extract, requires: extract.item@1, with: { branch: '$1' }");
    const publicLowered = lowerGraphV2(publicGraph);
    if (!publicLowered.template) throw new Error(`public branches refused: ${JSON.stringify(publicLowered.errors)}`);
    const publicFile = join(root, 'public.yaml'); writeFileSync(publicFile, publicGraph);
    const publicOrder: string[] = [];
    let bothStarted!: () => void, finishA!: () => void, finishB!: () => void;
    const startedGate = new Promise<void>(resolve => { bothStarted = resolve; });
    const aGate = new Promise<void>(resolve => { finishA = resolve; });
    const bGate = new Promise<void>(resolve => { finishB = resolve; });
    let startedCount = 0;
    let providers = emptyGraphCapabilityRegistry();
    providers = registerGraphCapabilityContract(providers, { id: 'extract.item@1', input: { type: 'object' }, output: { type: 'object' } });
    providers = registerGraphCapabilityProviderDeclaration(providers, {
      id: 'fake-extract', provides: ['extract.item@1'], tier: 'free',
      invoke: async (context) => {
        const id = (context.nodeInput as { branch: string }).branch;
        publicOrder.push(`${id}:start`);
        if (++startedCount === 2) bothStarted();
        await (id === 'a' ? aGate : bGate);
        publicOrder.push(`${id}:finish`);
        return { ok: true, outcome: 'ok', result: { id }, evidence: { id } };
      },
    });
    let settled = false;
    const pending = runGraph(publicFile, { runId: 'weave-overlap', quiet: true, deps: { root, capabilityProviders: providers } }).finally(() => { settled = true; });
    const persistedNodes = (): string[] => {
      const state = JSON.parse(readFileSync(join(root, 'graph-runs', 'parallel-scene', 'weave-overlap.json'), 'utf8')) as { nodes: Array<{ nodeId: string }> };
      return state.nodes.map(node => node.nodeId);
    };
    try {
      await Promise.race([startedGate, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Weave branches did not overlap')), 2000))]);
      if (settled || persistedNodes().includes('joined') || publicOrder.slice().sort().join(',') !== 'a:start,b:start') throw new Error('Weave join did not wait for both branches');
      finishA();
      await Promise.race([new Promise<void>((resolve, reject) => {
        const check = () => publicOrder.includes('a:finish') ? resolve() : settled ? reject(new Error('Weave run finished before both branches')) : setTimeout(check, 5);
        check();
      }), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Weave branch did not finish')), 2000))]);
      if (settled || persistedNodes().includes('joined') || publicOrder.includes('b:finish')) throw new Error('Weave join ran before the second branch finished');
    } finally { finishA(); finishB(); }
    const publicRun = await pending;
    if (publicRun.status !== 'done' || !publicRun.nodes.map(n => n.nodeId).includes('joined') || publicOrder.join(',') !== 'a:start,b:start,a:finish,b:finish' && publicOrder.join(',') !== 'b:start,a:start,a:finish,b:finish') throw new Error(`public graph did not join both branches: ${JSON.stringify({ status: publicRun.status, reason: publicRun.reason, order: publicOrder })}`);
    const lowered = lowerGraphV2(graph, { trustedRecipes: true });
    if (!lowered.oldForm || lowered.errors.length) throw new Error(`lowering failed: ${JSON.stringify(lowered.errors)}`);
    const file = join(root, 'graph.yaml'); writeFileSync(file, stringify(lowered.oldForm));
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const order: string[] = [];
    let release!: () => void;
    const both = new Promise<void>(r => { release = r; });
    let started = 0;
    const handler = (id: string, fail: boolean) => async () => {
      order.push(`${id}:start`); if (++started === 2) release();
      await Promise.race([both, new Promise<void>((_, reject) => setTimeout(() => reject(new Error('branches did not overlap')), 2000))]);
      order.push(`${id}:finish`); return { ok: !fail, outcome: fail ? 'fail' : 'ok', evidence: { id } };
    };
    const run = await runGraph(file, { quiet: true, deps: { root, inProcessHandlers: { a: handler('a', false), b: handler('b', false) } } });
    const parallel = run.status === 'done' && order.slice(0, 2).sort().join(',') === 'a:start,b:start' && order.slice(2).sort().join(',') === 'a:finish,b:finish' && run.nodes.map(n => n.nodeId).includes('joined');
    order.length = 0; started = 0;
    const failed = await runGraph(file, { quiet: true, deps: { root, inProcessHandlers: { a: handler('a', true), b: handler('b', false) } } });
    const failurePolicy = failed.nodes.map(n => n.nodeId).includes('failed') && !failed.nodes.map(n => n.nodeId).includes('done');
    const expected: Record<string, string[]> = {
      'graphs/release/release-loop-fanout.yaml': ['cutoff:pre-gate-join', 'traffic-npm-published:release-post-publish-join'],
      'graphs/demo/kd-event-prep/kd-event-prep.yaml': ['rfp-crosscheck:gather-1', 'booth-image-edit:gather-2'],
      'graphs/demo/invest-orch/invest-orch.yaml': ['plan:gather', 'factsheet:panel-join'],
    };
    const comparisons: Record<string, boolean> = {};
    for (const [path, pairs] of Object.entries(expected)) {
      const old = readFileSync(resolve(path), 'utf8');
      const original = parseGraphTemplateYaml(old, path);
      const converted = lowerGraphV2(weaveFromOldForm(old).text, { label: path, trustedRecipes: true, withoutUnits: true });
      const shape = (edges: readonly import('../../../self-implement/graph-yaml.js').GraphEdgeSpec[]) => edges.filter(e => e.branches).map(e => ({ from: e.from, join: e.join, branches: e.branches }));
      const before = original.template ? shape(original.template.edges) : [];
      const after = converted.template ? shape(converted.template.edges) : [];
      comparisons[path] = JSON.stringify(before.map(e => `${e.from}:${e.join}`)) === JSON.stringify(pairs) && JSON.stringify(before) === JSON.stringify(after);
    }
    ctx.recorder.event('parallel checks', { parallel, failurePolicy, comparisons, order });
    if (!parallel || !failurePolicy || Object.values(comparisons).some(x => !x)) throw new Error(`parallel checks failed: ${JSON.stringify({ parallel, failurePolicy, comparisons })}`);
    return { ok: true };
  },
}];
