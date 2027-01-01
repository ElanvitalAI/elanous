import { readGraphFile } from '../../../../../src/graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { canvasViewAdapter } from './canvas-view-adapter';
import { buildGraphFromDefinition, projectSupervisedGraph } from './workflow-graph-layout';

for (const seed of ['alpha', 'beta', 'gamma']) {
  test(`seed ${seed}: agent ports and supervised graph and unit expansion`, () => {
    const yaml = `apiVersion: elanous/loop-agent@3\nidentity: { id: ${seed} }\nmanifest: { name: ${seed} }\nsupervises:\n  - graph: example\n`;
    const graph = { nodes: [{ node_id: 'first', call: { unit: 'entry@1' } }, { node_id: 'done', kind: 'gate' }], edges: [{ from: 'first', map: { ok: 'done' } }] };
    const unit = parse(readFileSync('graphs/units/entry/entry.yaml', 'utf8'));
    const result = canvasViewAdapter({ yaml, graphs: { example: graph }, units: { 'entry@1': unit }, expanded: [seed, 'first'] });
    expect(result?.ports).toEqual(['body', 'brain', 'browser', 'skills', 'secrets']);
    expect(result?.name).toBe(seed);
    expect(result?.graphs[0]?.nodes.map(n => n.id)).toEqual(['first', 'done']);
    expect(result?.graphs[0]?.nodes[1]?.badge).toBe('gate');
    expect(result?.graphs[0]?.edges).toEqual([{ id: 'first->done', source: 'first', target: 'done' }]);
    expect(result?.graphs[0]?.units[0]?.nodes.map(n => n.id)).toContain('intake');
    expect(result?.graphs[0]?.units[0]?.edges).toContainEqual({ id: 'intake->queue', source: 'intake', target: 'queue' });
    expect(result?.missing).toEqual([]);
    expect(canvasViewAdapter({ yaml, graphs: { example: graph } })?.graphs).toEqual([]);
  });
}

test('invalid agent is rejected and ordinary workflow projection is preserved', () => {
  expect(canvasViewAdapter({ yaml: 'name: ordinary', graphs: {} })).toBeNull();
  const nodes = [{ id: 'a', bash: 'hello' }, { id: 'b', prompt: 'go', depends_on: ['a'] }];
  expect(projectSupervisedGraph('ordinary', { nodes })).toEqual(buildGraphFromDefinition({ name: 'ordinary', nodes }));
});

test('unresolved supervised graph is reported without leaking resource values', () => {
  const yaml = 'apiVersion: elanous/loop-agent@3\nidentity: { id: sample }\nsupervises: [{ graph: absent }]\nsecrets: { credential: private-value }';
  const result = canvasViewAdapter({ yaml, graphs: {}, expanded: ['sample'] });
  expect(result?.missing).toEqual(['absent']);
  expect(JSON.stringify(result)).not.toContain('private-value');
});

test('repository agent.yaml expands its declared supervised graph', () => {
  // Any agent of the repository will do: one named here was removed one day, and this test stayed red (12-29).
  const agents = readdirSync('graphs/loop-agents').map((name) => `graphs/loop-agents/${name}/agent.yaml`).filter((file) => existsSync(file)).map((file) => {
    const yaml = readFileSync(file, 'utf8'), agent = parse(yaml) as { identity: { id: string }; supervises?: Array<{ graph: string }> };
    return { yaml, id: agent.identity.id, ids: (agent.supervises ?? []).map((row) => row.graph) };
  });
  const whole = agents.find(({ ids }) => ids.length > 0 && ids.every((id) => existsSync(`graphs/triggers/${id}.yaml`)))!;
  const graphs = Object.fromEntries(whole.ids.map((id) => [id, readGraphFile(`graphs/triggers/${id}.yaml`)]));
  const result = canvasViewAdapter({ yaml: whole.yaml, graphs, expanded: [whole.id] });
  expect(result?.id).toBe(whole.id);
  expect(result?.graphs.map((graph) => graph.id)).toEqual(whole.ids);
  for (const graph of result!.graphs) expect(graph.nodes.length, graph.id).toBeGreaterThan(0);
  expect(result?.missing).toEqual([]);
});

test('direct graph-runner edges remain visible alongside outcome edges', () => {
  const graph = parse(readFileSync('graphs/default-loop.yaml', 'utf8'));
  expect(projectSupervisedGraph('default-loop', graph).edges).toContainEqual({ id: 'hold->freeze-check', source: 'hold', target: 'freeze-check' });
});

test('fan-out edges show each branch and its join', () => {
  const nodes = ['start', 'left', 'right', 'join'].map(node_id => ({ node_id, kind: 'gate' }));
  const edges = [{ from: 'start', on: 'outcome', branches: { ok: ['left', 'right'] }, join: 'join' }];
  expect(projectSupervisedGraph('fan-out', { nodes, edges }).edges).toEqual([
    { id: 'start->left', source: 'start', target: 'left' },
    { id: 'left->join', source: 'left', target: 'join' },
    { id: 'start->right', source: 'start', target: 'right' },
    { id: 'right->join', source: 'right', target: 'join' },
  ]);
});

test('v2 graph includes declared terminal and its edge', () => {
  const graph = { apiVersion: 'elanous.dev/graph/v2', nodes: [{ id: 'read', type: 'store' }], edges: [{ from: 'read', to: 'done' }], terminal: ['done'] };
  const result = projectSupervisedGraph('v2', graph);
  expect(result.nodes.map(n => n.id)).toEqual(['read', 'done']);
  expect(result.nodes[0]?.badge).toBe('store');
  expect(result.edges).toEqual([{ id: 'read->done', source: 'read', target: 'done' }]);
});

test('seed diamond: supervised canvas positions follow branch and join edges', () => {
  const yaml = 'apiVersion: elanous/loop-agent@3\nidentity: { id: diamond }\nsupervises: [{ graph: flow }]';
  const nodes = ['join', 'right', 'start', 'left'].map(node_id => ({ node_id, kind: 'gate' }));
  const edges = [{ from: 'start', branches: { ok: ['left', 'right'] }, join: 'join' }];
  const graph = canvasViewAdapter({ yaml, graphs: { flow: { nodes, edges } }, expanded: ['diamond'] })!.graphs[0]!;
  const placed = new Map(graph.nodes.map(node => [node.id, node.position.x]));
  expect(placed.get('start')!).toBeLessThan(placed.get('left')!);
  expect(placed.get('start')!).toBeLessThan(placed.get('right')!);
  expect(placed.get('left')!).toBeLessThan(placed.get('join')!);
  expect(placed.get('right')!).toBeLessThan(placed.get('join')!);
  expect(graph.edges.map(edge => edge.id)).toEqual(['start->left', 'left->join', 'start->right', 'right->join']);
});

test('seed scoped: agent and graph node identities expand independently', () => {
  const yaml = 'apiVersion: elanous/loop-agent@3\nidentity: { id: same }\nsupervises: [{ graph: one }, { graph: two }]';
  const graph = { nodes: [{ node_id: 'same', call: 'entry@1' }] };
  const input = { yaml, graphs: { one: graph, two: graph }, units: { 'entry@1': { nodes: [{ node_id: 'inside' }] } } };
  const closedUnits = canvasViewAdapter({ ...input, scopedExpansion: { agent: true, units: [] } });
  expect(closedUnits?.graphs.map(item => item.units.length)).toEqual([0, 0]);
  const openOne = canvasViewAdapter({ ...input, scopedExpansion: { agent: true, units: [JSON.stringify(['same', 'one', 'same'])] } });
  expect(openOne?.graphs.map(item => item.units.length)).toEqual([1, 0]);
});
