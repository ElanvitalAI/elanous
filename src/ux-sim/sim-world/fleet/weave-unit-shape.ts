import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { runGraph, validateUnitCalls } from '../../../graph-runner/runner.js';
import { shapeGraphUnit } from '../../../graph-runner/unit-shape.js';
import { parse as parseYaml } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const unit = `apiVersion: elanous.dev/graph/v2
graph: { id: worker, version: 1.0.0, layer: unit, purpose: Shape a worker }
unit:
  inputs: [ask]
  outputs: [result, evidence]
  exits: [done, failed]
  shape_points: { skip: [review], recipe: [draft] }
entry: draft
nodes:
  - { id: draft, type: agent }
  - { id: review, type: agent }
edges:
  - { from: draft, on: outcome, map: { done: review, failed: failed } }
  - { from: review, to: done }
terminal: [done, failed]
`;
export const parent = (shape: string) => `graph_id: parent
version: 1
entry_node: invoke
terminal_nodes: [done, failed]
nodes:
  - node_id: invoke
    kind: subgraph
    recipe: none
    max_visits: 1
    call:
      unit: worker@1
      shape: ${shape}
    budget: { inner_steps: 16 }
    contract: { inputs: [ask], tools: none, outputs: [result, evidence] }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: invoke, on: outcome, map: { done: done, failed: failed } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-UNIT-SHAPE', title: 'Weave unit shape points control a called unit',
  async run(ctx) {
    const root = ctx.universeRoot, units = join(root, 'units'), caller = join(root, 'parent.yaml');
    mkdirSync(units, { recursive: true });
    writeFileSync(join(units, 'worker.yaml'), unit);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(join(units, 'recipes.yaml'), '{}\n');
    writeFileSync(caller, parent("{ skip: [review], recipe: { draft: 'handler:shaped' } }"));
    const unitParsed = parseGraphTemplateYaml(unit, join(units, 'worker.yaml'));
    if (!unitParsed.template || unitParsed.errors.length) return simWorldFailure(`expected valid unit; observed ${JSON.stringify(unitParsed.errors)}`);
    const shaped = shapeGraphUnit(unit, unitParsed.template, { skip: ['review'], recipe: { draft: 'handler:shaped' } }, join(units, 'worker.yaml'));
    const nodes = (parseYaml(shaped.source) as { nodes: { node_id: string }[] }).nodes;
    if (nodes.map(node => node.node_id).includes('review')) return simWorldFailure(`expected review removed; observed ${JSON.stringify(nodes)}`);
    const seen: string[] = [];
    const handler = (name: string) => async () => { seen.push(name); return { ok: true, outcome: 'done', result: 'ok', evidence: { simulated: true } }; };
    const state = await runGraph(caller, { input: { ask: 'hello' }, deps: { root, inProcessHandlers: {
      base: handler('base'), shaped: handler('shaped'), review: handler('review'),
    } } });
    ctx.recorder.event('weave-call', { status: state.status, seen });
    if (state.status !== 'done' || JSON.stringify(seen) !== '["shaped"]') return simWorldFailure(`called weave unit: ${state.status} ${JSON.stringify(seen)}`);
    const parsed = parseGraphTemplateYaml(parent("{ recipe: { review: 'handler:shaped' } }"), caller);
    if (!parsed.template || parsed.errors.length) return simWorldFailure('undeclared case parent invalid');
    let refused = false;
    try { validateUnitCalls(parsed.template, caller); } catch (error) { refused = error instanceof Error && error.message.includes('unit shape recipe is not declared'); }
    if (!refused) return simWorldFailure('undeclared recipe was not refused');
    ctx.recorder.event('undeclared-refused', { refused });
    return { ok: true };
  },
}];
