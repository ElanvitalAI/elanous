import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { operationsGraphFiles, weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { parseAllDocuments, stringify } from 'yaml';
import { defaultProductionInProcessHandlers, requireInProcessHandler } from '../../../graph-runner/in-process-registry.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-CALLS-BUILT-IN-HANDLERS',
  title: 'Weave invokes registered built-in handlers with their values',
  async run(ctx) {
    const file = resolve('graphs/weave-handler-evidence/graph.yaml');
    const state = await runGraph(file, { deps: { root: ctx.universeRoot } });
    const receipt = JSON.parse(String(state.nodes[0]?.output));
    assert.equal(state.status, 'done');
    assert.equal(receipt.evidence.handler, 'map-reduce-map');
    assert.equal(receipt.outcome, 'refused');
    assert.equal(receipt.result.reason, 'split strategy unknown is not one of items | groups | given');
    // Migration preserves both recipe and arbitrary values, independently of the runtime check above.
    const old = `graph_id: sample\nversion: 1\nentry_node: start\nterminal_nodes: [done]\nnodes:\n  - { node_id: start, kind: agent, recipe: 'handler:map-reduce-map', max_visits: 1, input: { split: { strategy: unknown }, flag: false, count: 0 } }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: start, on: outcome, map: { refused: done } }\n`;
    const lowered = lowerGraphV2(weaveFromOldForm(old).text, { trustedRecipes: true });
    assert.deepEqual(lowered.errors, []);
    const node = lowered.template?.nodes[0];
    assert.equal(node?.recipe, 'handler:map-reduce-map');
    assert.deepEqual(node?.input, { split: { strategy: 'unknown' }, flag: false, count: 0 });
    // Every old-form handler node in the shipped graph inventory must survive conversion and lowering.
    // Isolate each node so unrelated unsupported graph features cannot hide a handler's result.
    let checked = 0, withInput = 0;
    const names = new Set<string>();
    for (const path of operationsGraphFiles([resolve('graphs')])) {
      for (const document of parseAllDocuments(readFileSync(path, 'utf8'))) {
        assert.deepEqual(document.errors, [], path);
        const graph = document.toJS();
        if (!graph || graph.apiVersion || !Array.isArray(graph.nodes)) continue;
        for (const source of graph.nodes) {
          if (!source || typeof source.recipe !== 'string' || !source.recipe.startsWith('handler:')) continue;
          checked++;
          names.add(source.recipe);
          if (source.input !== undefined) withInput++;
          const start = 'roster-node', terminal = 'done', fixtureId = 'handler-roster';
          const original = stringify({ graph_id: fixtureId, version: 1, entry_node: start, terminal_nodes: [terminal],
            nodes: [{ ...source, node_id: start }, { node_id: terminal, kind: 'gate', recipe: 'none', max_visits: 1 }],
            edges: [{ from: start, on: 'outcome', map: { done: terminal } }] });
          const migrated = weaveFromOldForm(original);
          const actual = lowerGraphV2(migrated.text, { trustedRecipes: true });
          assert.deepEqual(actual.errors, [], `${path}: ${source.node_id}`);
          assert.equal(actual.template?.nodes[0]?.recipe, source.recipe, `${path}: ${source.node_id} recipe`);
          assert.deepEqual(actual.template?.nodes[0]?.input, source.input, `${path}: ${source.node_id} values`);
        }
      }
    }
    // Every old-form handler node of the shipped graphs is walked above. Their number falls as graphs move to weave, so a
    // fixed count (263 nodes, 173 names in mid-December) turned this scene red on main; only «some were walked» is asked.
    assert.ok(checked > 0 && names.size > 0, 'the shipped graphs hold old-form handler nodes to walk');
    assert.ok(withInput > 0, 'some of those nodes carry values');
    // A recipe must not be silently ignored by a capability dispatch.
    const conflict = readFileSync(file, 'utf8').replace('type: agent', 'type: store\n    requires: store.read@1');
    assert.ok(lowerGraphV2(conflict, { trustedRecipes: true }).errors.some(e => e.message === 'recipe cannot be combined with a capability or memory action'));
    // The real runner preflights all nodes before any handler is invoked. A custom registry is only a fake device here.
    const bad = resolve('graphs/weave-handler-evidence/unknown.yaml');
    let calls = 0;
    await assert.rejects(runGraph(bad, { madeByUs: true, deps: { root: ctx.universeRoot, inProcessHandlers: { first: () => { calls++; return { ok: true, outcome: 'done' }; } } } }), /unknown in-process handler for second: not-registered/);
    assert.equal(calls, 0);
    const run = await runGraph(resolve('graphs/weave-words-and-our-recipes/graph.yaml'), { deps: { root: ctx.universeRoot } });
    const output = JSON.parse(String(run.nodes.find(n => n.nodeId === run.path[0])?.output ?? '{}'));
    const handlerNames = [...Object.keys(defaultProductionInProcessHandlers()), 'release-published', 'kit-mail-route', 'kit-host-pick', 'kit-reap-simulation', 'kit-trigger-lock-simulation', 'kit-secret-lease-simulation', 'organ-html-report'];
    const values = { marker: 'literal', count: 0, enabled: false, nested: { items: ['one', 'two'] } };
    for (const name of handlerNames) {
      requireInProcessHandler(`handler:${name}`, 'work', undefined);
      const source = stringify({ apiVersion: 'elanous.dev/graph/v2', graph: { id: 'sample', version: '1.0.0', layer: 'flow', purpose: 'test' }, entry: 'work', nodes: [{ id: 'work', type: 'agent', handler: name, with: values }], edges: [{ from: 'work', to: 'done' }], terminal: ['done'] });
      const lowered = lowerGraphV2(source, { trustedRecipes: true });
      const node = lowered.template?.nodes.find(n => n.nodeId === lowered.template?.entryNode);
      if (lowered.errors.length || node?.recipe !== `handler:${name}` || JSON.stringify(node.input) !== '{"marker":"literal","count":0,"enabled":false,"nested":{"items":["one","two"]}}') return { ok: false, diff: `handler name or values lost: ${name} ${JSON.stringify(lowered.errors)}` };
    }
    const missing = join(ctx.universeRoot, 'missing-handler.yaml');
    writeFileSync(missing, `graph_id: missing-handler\nversion: 1\nentry_node: first\nterminal_nodes: [done]\nnodes:\n  - { node_id: first, kind: agent, recipe: 'handler:kit-trigger-lock-simulation', max_visits: 1 }\n  - { node_id: later, kind: agent, recipe: 'handler:not-registered', max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: first, to: later }\n  - { from: later, to: done }\n`);
    writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
    let invoked = false;
    let refusal = '';
    try {
      await runGraph(missing, { deps: { root: ctx.universeRoot, inProcessHandlers: { 'kit-trigger-lock-simulation': () => { invoked = true; return { ok: true, outcome: 'done' }; } } } });
    } catch (error) { refusal = String(error); }
    ctx.recorder.event('handler.result', { status: run.status, output, rosterCount: handlerNames.length, invoked, refusal });
    if (run.status !== 'done' || output.result?.available !== true) return { ok: false, diff: `node values not passed: ${JSON.stringify(output)}` };
    if (invoked || !refusal.includes('unknown in-process handler for later: not-registered')) return { ok: false, diff: `unknown handler not refused before execution: ${refusal}` };
    ctx.recorder.event('weave-handlers', { invoked: true, preserved: true, refusedBeforeStart: true });
    return { ok: true };
  },
}];
