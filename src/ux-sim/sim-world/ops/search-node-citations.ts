// SEARCH-NODE-CITATIONS — v2 store op search returns citations; cite:true summary fails post invariant on empty citations
// Drives the real runGraph + graph v2 lowering + the knowledge store.read@1 provider against a fake vault (files in
// ctx.universeRoot searched line by line) and compares node records to literals.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createKnowledgeStoreReadRegistry, type KnowledgeSearchFn } from '../../../graph-unify/wf-data-bind.js';
import { registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

const GRAPH = `apiVersion: elanous.dev/graph/v2
graph: { id: search-cite-sim, version: 1.0.0, layer: flow, purpose: knowledge search then cited summary }
entry: search
nodes:
  - { id: search, type: store, with: { op: search, collection: knowledge, query: "$input.q", limit: 5 } }
  - { id: digest, type: llm-judge, requires: summary.compose@1, with: { cite: true, citations: "$search.result.citations" } }
edges:
  - { from: search, on: outcome, map: { done: digest, failed: failed } }
  - { from: digest, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`;

function fakeVault(dir: string): KnowledgeSearchFn {
  return async ({ query, limit }) => {
    const needle = String(query ?? '').toLowerCase().split(/\s+/u)[0] ?? '';
    const matches = readdirSync(dir).sort().flatMap(file => readFileSync(join(dir, file), 'utf8').split('\n')
      .flatMap((line, index) => needle && line.toLowerCase().includes(needle) ? [{ path: file, lineNumber: index + 1, snippet: line }] : []));
    return { output: `${matches.length} matches`, matches: matches.slice(0, limit ?? 5) };
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SEARCH-NODE-CITATIONS',
    title: "v2 store op search returns citations; cite:true summary fails post invariant on empty citations",
    async run(ctx) {
      const root = join(ctx.universeRoot, 'search-cite');
      const vault = join(root, 'vault');
      mkdirSync(vault, { recursive: true });
      writeFileSync(join(vault, 'a.md'), 'intro\nThe graph runner drives every node.\n');
      writeFileSync(join(vault, 'b.md'), 'graph edges route outcomes\n');
      writeFileSync(join(root, 'recipes.yaml'), '{}\n');
      const graphPath = join(root, 'graph.yaml');
      writeFileSync(graphPath, GRAPH);
      let registry = createKnowledgeStoreReadRegistry(fakeVault(vault));
      registry = registerGraphCapabilityContract(registry, { id: 'summary.compose@1', input: { type: 'object' }, output: { type: 'object' } });
      registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'sim-summary', provides: ['summary.compose@1'], tier: 'free',
        invoke: context => {
          const citations = (context.nodeInput as { citations?: unknown }).citations;
          return { ok: true, outcome: 'done', result: { summary: 'digest', citations: Array.isArray(citations) ? citations : [] } };
        } });
      const run = async (q: string) => {
        const state = await runGraph(graphPath, { input: { q }, quiet: true, deps: { root, capabilityProviders: registry } });
        const node = (id: string) => {
          const record = state.nodes.find(item => item.nodeId === id);
          const payload = JSON.parse(String(record?.output ?? 'null')) as {
            outcome?: unknown;
            result?: unknown;
            error?: unknown;
          } | null;
          return { ...payload, ok: record?.ok };
        };
        return { status: state.status, search: node('search'), digest: node('digest') };
      };

      const hit = await run('graph runner');
      ctx.recorder.event('search.hit', { status: hit.status, citations: (hit.search.result as { citations?: unknown })?.citations });
      const wantHit = JSON.stringify([
        { source: 'a.md', span: { line: 2, text: 'The graph runner drives every node.' }, score: 1 },
        { source: 'b.md', span: { line: 1, text: 'graph edges route outcomes' }, score: 0.5 },
      ]);
      const gotHit = JSON.stringify((hit.search.result as { citations?: unknown })?.citations);
      if (hit.status !== 'done' || gotHit !== wantHit || hit.digest.ok !== true)
        return { ok: false, diff: `hit: status=${hit.status} citations=${gotHit} digest.ok=${hit.digest.ok}`, reason: 'search did not return the 2 expected citations' };

      const miss = await run('zeppelin');
      const missResult = miss.search.result as { citations?: unknown; reason?: unknown } | undefined;
      ctx.recorder.event('search.miss', { status: miss.status, searchOutcome: miss.search.outcome, digestError: miss.digest.error });
      if (miss.search.ok !== true || miss.search.outcome !== 'done' || JSON.stringify(missResult?.citations) !== '[]' || missResult?.reason !== 'no matches')
        return { ok: false, diff: `miss search: ${JSON.stringify(miss.search)}`, reason: 'zero hits must be done with empty citations and a reason' };
      if (miss.digest.ok !== false || miss.digest.outcome !== 'failed'
        || miss.digest.error !== 'post-invariant: cite requires non-empty result.citations' || miss.status !== 'failed')
        return { ok: false, diff: `miss digest: ${JSON.stringify(miss.digest)} status=${miss.status}`, reason: 'cite:true summary did not fail its post invariant' };

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 2 });
      return { ok: true };
    },
  },
];
