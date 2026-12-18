import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { graphOf } from '../../../loop-agent/v3/supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const agent = `apiVersion: elanous/loop-agent@3
manifest: { name: a1, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate] }, provides: { agent: a1, kpis: [health] } }
identity: { id: a1, soul: soul.md }
soul: { purpose: check health, values: [facts], do_not: [never guess], voice: short, serves: [TC] }
supervisor: { duty: landing }
policies: { minimum: 1 }
kpis: [{ name: health, at_least: $policies.minimum }]
wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: '{stateRoot}/sim/wake' }] } } } }
body:
  entry_node: start
  terminal_nodes: [done]
  nodes:
    - { node_id: start, kind: gate }
    - { node_id: a, kind: gate, canary_kind: smoke, attribution: release, target_selection: { cohort: stable, percent: 5 } }
    - { node_id: b, kind: gate, canary_kind: broad, attribution: ops, target_selection: { cohort: beta, percent: 25 } }
    - { node_id: done, kind: gate }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-CANARY-LADDER-GRAPH-1',
  title: 'Canary steps retain metadata and follow YAML edge order',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'a1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'soul.md'), '# Canary fixture\n');
    // Keep declaration order fixed and change only the success routes.
    for (const [first, second, expected] of [
      ['a', 'b', { start: 'a', a: 'b', b: 'done' }],
      ['b', 'a', { start: 'b', a: 'done', b: 'a' }],
    ] as const) {
      writeFileSync(join(dir, 'agent.yaml'), agent + `  edges:
    - { from: start, map: { ok: ${first} } }
    - { from: ${first}, map: { ok: ${second} } }
    - { from: ${second}, map: { ok: done } }
`);
      const { compiled, errors } = lintAgentDir(dir);
      if (!compiled || errors.length) return simWorldFailure(errors.join('\n'));
      const graph = graphOf(compiled);
      const routes = Object.fromEntries(graph.edges.map(edge => [edge.from, edge.map.ok]));
      ctx.recorder.event('canary.graph', { routes, nodes: compiled.body.nodes });
      if (graph.entry !== 'start' || !isDeepStrictEqual(graph.terminal, ['done']) || !isDeepStrictEqual(routes, expected)) {
        return simWorldFailure(`Unexpected canary routes: ${JSON.stringify(routes)}`);
      }
      const nodes = compiled.body.nodes.map(({ node_id, ...fields }) => [node_id, fields]);
      if (!isDeepStrictEqual(nodes, [
        ['start', { kind: 'gate', optional: false }],
        ['a', { kind: 'gate', optional: false, canaryKind: 'smoke', attribution: 'release', targetSelection: { cohort: 'stable', percent: 5 } }],
        ['b', { kind: 'gate', optional: false, canaryKind: 'broad', attribution: 'ops', targetSelection: { cohort: 'beta', percent: 25 } }],
        ['done', { kind: 'gate', optional: false }],
      ])) return simWorldFailure(`Unexpected compiled nodes: ${JSON.stringify(compiled.body.nodes)}`);
    }
    return { ok: true };
  },
}];
