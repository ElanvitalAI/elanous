import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadGraphPluginFromDir } from '../../../graph-runner/graph-manifest-loader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = (extra: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: example, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes:
  - { id: start, type: gate${extra} }
edges:
  - { from: start, on: outcome, map: { done: done } }
terminal: [done]
`;
const agentGraph = (extra: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: example, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes:
  - { id: start, type: agent${extra} }
edges:
  - { from: start, on: outcome, map: { done: done, ok: done } }
terminal: [done]
`;
const caller = `apiVersion: elanous.dev/graph/v2
graph: { id: caller, version: 1.0.0, layer: flow, purpose: test }
entry: call
nodes:
  - id: call
    type: execute
    call: outer-unit@^1
    budget: { inner_steps: 3 }
    contract: { inputs: [], tools: read-only, outputs: [] }
edges:
  - { from: call, on: outcome, map: { done: done } }
terminal: [done]
`;
// The same call behind an ask: the check for a person at launch lets it through, so the door for our own recipes has to refuse it.
const askedCaller = caller.replace('entry: call', 'entry: ask')
  .replace('nodes:\n', "nodes:\n  - { id: ask, type: hitl, hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] } }\n")
  .replace('edges:\n', 'edges:\n  - { from: ask, on: outcome, map: { approved: call, rejected: done } }\n');
// 출처: #38482 linear fixture graph visits each node once.
  const unit = (id: string, node: string) => `graph_id: ${id}\nversion: 1\nentry_node: start\nterminal_nodes: [done]\nunit: { inputs: [], outputs: [], exits: [done] }\nnodes:\n  - ${node}\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: start, on: outcome, map: { done: done } }\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-MEMBER-CANNOT-REACH-INSIDE',
  title: 'Untrusted weaves cannot name internal recipes',
  async run(ctx) {
    const root = ctx.universeRoot;
    ctx.readProduct('graphs/weave-words-and-our-recipes/graph.yaml');
    const denied = async (action: () => unknown | Promise<unknown>): Promise<boolean> => {
      try { await action(); return false; }
      catch (error) { return error instanceof Error && error.message.includes('only allowed in verified shipped graphs'); }
    };
    for (const source of ['member', 'import', 'plugin']) {
      const dir = join(root, source); mkdirSync(dir, { recursive: true });
      const file = join(dir, 'flow.yaml');
      if (source === 'plugin') writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'example-graphs', version: '1.0.0', extensions: { 'ai.elanous': { graphs: ['./flow.yaml'], graphManifests: { example: { purpose: 'Example', allow: { recipes: [] }, hitl: [] } } } } }));
      for (const extra of [", recipe: 'handler:test'", ", recipe: 'cmd:test'", ", ext: { plugin.note: 'handler:test' }", ", with: { note: 'cmd:test' }"]) {
        writeFileSync(file, graph(extra));
        if (!await denied(() => runGraph(file, { deps: { root: join(dir, 'state') }, quiet: true }))) return simWorldFailure(`${source} runner accepted ${extra}`);
        if (source === 'plugin' && !await denied(() => loadGraphPluginFromDir(dir))) return simWorldFailure(`plugin loader accepted ${extra}`);
      }
      const directMarker = join(dir, 'direct-ran.txt');
      writeFileSync(join(dir, 'recipes.yaml'), `mark:\n  command: "touch '${directMarker}'"\n`);
      for (const extra of [
        ", recipe: 'handler:kit-trigger-lock-simulation', with: { syntheticLock: { occupied: false } }",
        ', handler: kit-trigger-lock-simulation, with: { syntheticLock: { occupied: false } }',
        ", recipe: 'cmd:mark'",
        ", ext: { plugin.note: 'handler:kit-trigger-lock-simulation' }",
        ", with: { note: 'cmd:mark' }",
      ]) {
        writeFileSync(file, agentGraph(extra));
        if (!await denied(() => runGraph(file, { deps: { root: join(dir, 'state') }, quiet: true }))) return simWorldFailure(`expected refusal ('only allowed in verified shipped graphs'), observed ${source} runner accepted ${extra}`);
        if (source === 'plugin' && !await denied(() => loadGraphPluginFromDir(dir))) return simWorldFailure(`expected refusal ('only allowed in verified shipped graphs'), observed plugin loader accepted ${extra}`);
        if (existsSync(directMarker)) return simWorldFailure(`expected no marker file, observed ${source} direct command created ${directMarker} (${extra})`);
      }
      mkdirSync(join(dir, 'units'));
      writeFileSync(join(dir, 'units', 'outer.yaml'), unit('outer-unit', '{ node_id: start, kind: subgraph, recipe: none, call: inner-unit@^1, budget: { inner_steps: 1 }, max_visits: 1, contract: { inputs: [], tools: read-only, outputs: [] } }'));
      writeFileSync(join(dir, 'units', 'inner.yaml'), unit('inner-unit', "{ node_id: start, kind: agent, recipe: 'handler:kit-trigger-lock-simulation', max_visits: 1 }"));
      const marker = join(dir, 'ran.txt');
      writeFileSync(join(dir, 'units', 'recipes.yaml'), `mark: "touch ${marker}"\n`);
      for (const recipe of ['handler:kit-trigger-lock-simulation', 'cmd:mark']) {
        writeFileSync(join(dir, 'units', 'inner.yaml'), unit('inner-unit', `{ node_id: start, kind: agent, recipe: '${recipe}', max_visits: 1 }`));
        writeFileSync(file, askedCaller);
        if (!await denied(() => runGraph(file, { deps: { root: join(dir, 'state') }, quiet: true }))) return simWorldFailure(`${source} runner accepted a called unit with ${recipe} behind an ask`);
        // Without the ask the launch refuses the call itself, and names it.
        writeFileSync(file, caller);
        let said = '';
        try { await runGraph(file, { deps: { root: join(dir, 'state') }, quiet: true }); } catch (error) { said = error instanceof Error ? error.message : String(error); }
        if (said !== "This step needs a person's approval on every path: call") return simWorldFailure(`${source} runner without an ask: ${said || 'accepted a called unit'}`);
        if (existsSync(marker)) return simWorldFailure(`${source}: the command of a called unit ran`);
      }
    }
    const shipped = resolve('graphs/weave-words-and-our-recipes/graph.yaml');
    if (!readFileSync(shipped, 'utf8').includes('handler: kit-trigger-lock-simulation\n    with: { syntheticLock: { occupied: false } }')) return simWorldFailure('shipped fixture changed');
    const run = await runGraph(shipped, { input: { syntheticLock: { occupied: false } }, deps: { root: join(root, 'state') }, quiet: true });
    if (run.status !== 'done' || !run.nodes.some(node => String(node.output).includes('weave-command-ran'))) return simWorldFailure('shipped handler and command did not run');
    ctx.recorder.event('reference-boundary', { sources: 3, hidden: 3, shipped: 'done' });
    return { ok: true };
  },
}];
