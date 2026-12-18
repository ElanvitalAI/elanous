import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getNodeKindRegistration, registerNodeKind, unregisterPluginNodeKind, type NodeKindEntry } from '../../../graph-kinds/registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SKILL-NODE-ENVELOPE',
  title: 'Route a skill result and its generated file through runGraph',
  async run({ universeRoot }) {
    const entry: NodeKindEntry = {
      graph: 'harness', kind: 'ops-skill-envelope:brief', plugin: 'ops-skill-envelope',
      description: 'Synthetic briefing skill', core: false,
      schema: { type: 'object' }, run: { skill: { name: 'brief' } },
    };
    const registration = registerNodeKind(entry);
    if (!registration.ok) return { ok: false, diff: JSON.stringify(registration) };
    const registered = getNodeKindRegistration(entry.graph, entry.kind)!;
    try {
      const graph = join(universeRoot, 'graph.yaml');
      const nodeId = 'brief';
      writeFileSync(graph, `
apiVersion: elanous.dev/graph/v2
graph: { id: ops-skill-envelope, version: 1.0.0, layer: flow, purpose: verify generated evidence }
entry: ${nodeId}
nodes:
  - id: ${nodeId}
    type: ops-skill-envelope:brief
    with: { ask: Summarize, with: { topic: graphs } }
edges:
  - { from: ${nodeId}, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`);
      const expected = 'Summary of graphs';
      const state = await runGraph(graph, {
        quiet: true,
        deps: { root: universeRoot, toolNode: { runSkill: async (slug, ask, options) => {
          if (slug !== 'brief' || ask !== 'Summarize' || options.with.topic !== 'graphs') {
            throw new Error('Wrong skill input envelope');
          }
          const file = join(options.artifactsDir, 'brief.txt');
          writeFileSync(file, expected);
          return { outcome: 'done', result: expected, evidence: { files: [pathToFileURL(file).href] } };
        } } },
      });
      const serialized = state.nodes.find(node => node.nodeId === nodeId)?.output;
      const output = typeof serialized === 'string' ? JSON.parse(serialized) : null;
      const files = output?.evidence?.files;
      if (state.status !== 'done' || output?.outcome !== 'done' || output?.result !== expected
        || files?.length !== 1 || readFileSync(new URL(files[0]), 'utf8') !== expected) {
        return { ok: false, diff: `Expected done, summary text and one readable media ref. Got ${JSON.stringify(output)}` };
      }
      return { ok: true };
    } finally {
      unregisterPluginNodeKind(entry.graph, entry.kind, entry.plugin!, registered);
    }
  },
}];
