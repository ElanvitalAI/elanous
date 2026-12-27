import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { operationsGraphFiles, weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { parseAllDocuments, stringify } from 'yaml';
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
    assert.ok(checked >= 263, 'all 263 existing old-form handler nodes must be covered');
    assert.ok(names.size >= 173, 'all 173 existing handler names must be covered');
    assert.ok(withInput >= 57, 'all 57 nodes with values must be covered');
    // A recipe must not be silently ignored by a capability dispatch.
    const conflict = readFileSync(file, 'utf8').replace('type: agent', 'type: store\n    requires: store.read@1');
    assert.ok(lowerGraphV2(conflict, { trustedRecipes: true }).errors.some(e => e.message === 'recipe cannot be combined with a capability or memory action'));
    // The real runner preflights all nodes before any handler is invoked. A custom registry is only a fake device here.
    const bad = resolve('graphs/weave-handler-evidence/unknown.yaml');
    let calls = 0;
    await assert.rejects(runGraph(bad, { madeByUs: true, deps: { root: ctx.universeRoot, inProcessHandlers: { first: () => { calls++; return { ok: true, outcome: 'done' }; } } } }), /unknown in-process handler for second: not-registered/);
    assert.equal(calls, 0);
    ctx.recorder.event('weave-handlers', { invoked: true, preserved: true, refusedBeforeStart: true });
    return { ok: true };
  },
}];
