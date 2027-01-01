import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'yaml';
import {
  GRAPH_LAYOUT_API_VERSION,
  applyV2NodeChanges,
  V1_CONVERT_HINT,
  moveV2Node,
  openWorkflowGraph,
  parseV2Layout,
  saveV2Canvas,
  v2GraphLayout,
  workflowGraphForm, v2Variant } from './workflow-v2-model';
import { WorkflowGraph, workflowEntryRail, workflowFlowEdges } from './WorkflowGraph';

const WorkflowWithEntryRail = parse(`apiVersion: elanous.dev/graph/v2
graph: { id: rail-demo, version: 1.0.0, layer: flow, purpose: rail }
loop:
  trigger:
    cron: "0 7 * * *"
    events: [scrap.shared]
    condition: { predicate: { kind: threshold, name: queue-depth } }
entry: a
nodes: [{ id: a, type: agent }]
edges: [{ from: a, on: outcome, map: { done: done } }]
terminal: [done]
`) as unknown;

describe('workflow entry rail', () => {
  test('lists v2 registry triggers without turning them into canvas nodes', () => {
    expect(workflowEntryRail({ version: 2, triggers: [{ id: 'manual', type: 'webhook' }] })).toEqual([
      { label: 'manual', detail: 'webhook' },
    ]);
  });
  test('leaves non-v2 workflows unchanged', () => {
    expect(workflowEntryRail({ version: 1, triggers: [{ id: 'manual' }] })).toEqual([]);
  });
  test('graph.yaml v2: loop.trigger is the rail (cron · events · condition), not a node', () => {
    expect(workflowEntryRail(WorkflowWithEntryRail)).toEqual([
      { label: 'cron', detail: '0 7 * * *' },
      { label: 'event', detail: 'scrap.shared' },
      { label: 'condition', detail: 'queue-depth' },
    ]);
  });
});

// ── C1 · U1 · E1 — open → move one node → save over every v2 graph in the repo ⊕ synthetic ones ──────────────────────
const REPO = resolve(import.meta.dir, '../../../../..');

function yamlFiles(dir: string): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return yamlFiles(path);
    return /\.ya?ml$/u.test(name) && !/\.layout\.ya?ml$/u.test(name) ? [path] : [];
  });
}

const repoV2 = [...yamlFiles(join(REPO, 'graphs')), ...yamlFiles(join(REPO, 'plugins'))]
  .map((path) => ({ name: path.slice(REPO.length + 1), text: readFileSync(path, 'utf8') }))
  .filter(({ text }) => /^apiVersion:\s*elanous\.dev\/graph\/v2\s*$/mu.test(text));

function synthetic(seed: number): string {
  // Deterministic shapes: chain length · fan-out · a rework self-loop · a terminal-only edge · triggers of each kind.
  const chainLength = 2 + (seed % 5);
  const ids = Array.from({ length: chainLength }, (_, i) => `s${seed}-n${i}`);
  const nodes = ids.map((id, i) => `  - id: ${id}\n    type: ${['agent', 'capability', 'judge', 'gate', 'subgraph'][(i + seed) % 5]}${i === 1 ? `\n    label: "Step ${seed}"` : ''}`).join('\n');
  const edges = ids.map((id, i) => {
    const next = ids[i + 1];
    const map = next ? `{ done: ${next}, rework: ${id}, failed: failed }` : '{ done: done, failed: failed }';
    return `  - { from: ${id}, on: outcome, map: ${map} }`;
  });
  if (chainLength > 3) edges.push(`  - { from: ${ids[0]}, to: ${ids[chainLength - 1]} }`);
  const trigger = [
    '  trigger: { cron: "*/15 * * * *" }',
    '  trigger: { events: [room.message, feed.item] }',
    '  trigger:\n    condition:\n      predicate: { kind: threshold, name: backlog }',
    '  trigger: { cron: "0 9 * * 1", events: [release.ready] }',
  ][seed % 4];
  return [
    `apiVersion: elanous.dev/graph/v2`,
    `# synthetic scene ${seed} — comments and key order must survive a save byte for byte`,
    `graph: { id: synthetic-${seed}, version: 0.0.${seed}, layer: flow, purpose: "합성 장면 ${seed}" }`,
    `loop:`,
    trigger,
    `entry: ${ids[0]}`,
    `nodes:`,
    nodes,
    `edges:`,
    ...edges,
    `terminal: [done, failed]`,
    `ext: { canvas-sim: { seed: ${seed} } }`,
    '',
  ].join('\n');
}

const SYNTHETIC_COUNT = 12;
const scenes = [
  ...repoV2.map(({ name, text }) => ({ name, text })),
  ...Array.from({ length: SYNTHETIC_COUNT }, (_, seed) => ({ name: `synthetic-${seed}`, text: synthetic(seed) })),
];

describe('CANVAS-WF-TO-V2 · open → move → save (U1: only the layout file changes)', () => {
  test(`scene set: ${repoV2.length} repo v2 graphs ⊕ ${SYNTHETIC_COUNT} synthetic`, () => {
    expect(repoV2.length).toBeGreaterThanOrEqual(5);
    let passed = 0;
    for (const scene of scenes) {
      const model = openWorkflowGraph(scene.text);
      expect(model?.form).toBe('v2');
      if (!model) continue;
      expect(model.readOnly).toBe(false);
      expect(model.nodes.length).toBeGreaterThan(0);
      // Triggers are rail rows, never nodes: no node id/type is a trigger.
      for (const node of model.nodes) expect(node.type).not.toMatch(/trigger/iu);
      const doc = parse(scene.text) as { loop?: { trigger?: unknown } };
      if (doc.loop?.trigger) expect(model.entryRail.length).toBeGreaterThan(0);
      // The drawn layout covers every node, laid out without a sidecar.
      const drawn = v2GraphLayout(model);
      expect(drawn.nodes.map((node) => node.id).sort()).toEqual(model.nodes.map((node) => node.id).sort());

      const before = saveV2Canvas(model);
      const target = model.nodes[model.nodes.length - 1]!.id;
      const moved = moveV2Node(model, target, { x: 400 + model.nodes.length, y: -40 });
      const after = saveV2Canvas(moved);
      expect(after.graphYaml).toBe(scene.text); // the graph file: byte-identical
      expect(after.graphYaml).toBe(before.graphYaml);
      expect(after.layoutYaml).not.toBe(before.layoutYaml); // the layout file: the one that changed
      const sidecar = parse(after.layoutYaml) as { apiVersion: string; graph: string; nodes: Record<string, { x: number; y: number }> };
      expect(sidecar.apiVersion).toBe(GRAPH_LAYOUT_API_VERSION);
      expect(sidecar.graph).toBe(model.graphId);
      expect(sidecar.nodes).toEqual({ [target]: { x: 400 + model.nodes.length, y: -40 } });
      // Reopen with the sidecar: the moved node is drawn where it was put, nothing else moved.
      const reopened = openWorkflowGraph(after.graphYaml, { layoutYaml: after.layoutYaml })!;
      const redrawn = v2GraphLayout(reopened);
      expect(redrawn.nodes.find((node) => node.id === target)!.position).toEqual({ x: 400 + model.nodes.length, y: -40 });
      for (const node of drawn.nodes.filter((n) => n.id !== target)) {
        expect(redrawn.nodes.find((n) => n.id === node.id)!.position).toEqual(node.position);
      }
      passed += 1;
    }
    expect(passed).toBe(scenes.length);
    console.info(`[CANVAS-WF-TO-V2] scenes=${scenes.length} (repo v2 ${repoV2.length} · synthetic ${SYNTHETIC_COUNT}) passed=${passed}`);
  });

  test('the sidecar keeps keys it does not edit and reads the graphs-API spelling (schema: graph-layout/v1)', () => {
    const text = synthetic(3);
    const layoutYaml = `apiVersion: ${GRAPH_LAYOUT_API_VERSION}\ngraph: synthetic-3@abc123def456\nnodes:\n  s3-n0: { x: 1, y: 2 }\nviewport: { x: 0, y: 0, zoom: 1.5 }\n`;
    const model = openWorkflowGraph(text, { layoutYaml })!;
    const saved = parse(saveV2Canvas(moveV2Node(model, 's3-n1', { x: 5, y: 6 })).layoutYaml) as Record<string, unknown>;
    expect(saved.graph).toBe('synthetic-3@abc123def456');
    expect(saved.viewport).toEqual({ x: 0, y: 0, zoom: 1.5 });
    expect(saved.nodes).toEqual({ 's3-n0': { x: 1, y: 2 }, 's3-n1': { x: 5, y: 6 } });
    expect(parseV2Layout('schema: graph-layout/v1\nnodes: { a: { x: 3, y: 4 } }\n', 'g').nodes).toEqual({ a: { x: 3, y: 4 } });
    expect(() => parseV2Layout('apiVersion: elanous.dev/graph/v2\nnodes: {}\n', 'g')).toThrow();
    expect(() => parseV2Layout(`apiVersion: ${GRAPH_LAYOUT_API_VERSION}\nnodes: { a: { x: nope, y: 1 } }\n`, 'g')).toThrow();
  });

  test('a rework self-loop is drawn: the editor\'s ReactFlow edges keep it', () => {
    const model = openWorkflowGraph(synthetic(2))!; // every synthetic node has `rework: <itself>`
    const drawn = workflowFlowEdges(v2GraphLayout(model));
    for (const node of model.nodes.slice(0, -1)) {
      expect(drawn.some((edge) => edge.source === node.id && edge.target === node.id)).toBe(true);
    }
    const repoRework = openWorkflowGraph(readFileSync(join(REPO, 'plugins/absorb/graph/absorb-build.yaml'), 'utf8'))!;
    expect(workflowFlowEdges(v2GraphLayout(repoRework)).some((edge) => edge.source === 'source-draft' && edge.target === 'source-draft')).toBe(true);
  });

  test('a drag follows the pointer and hands over the layout only when it ends', () => {
    const model = openWorkflowGraph(synthetic(4))!;
    const id = model.nodes[1]!.id;
    const during = applyV2NodeChanges(model, [{ type: 'position', id, position: { x: 10, y: 10 }, dragging: true }]);
    expect(during.settled).toBe(false);
    expect(v2GraphLayout(during.model).nodes.find((node) => node.id === id)!.position).toEqual({ x: 10, y: 10 });
    const end = applyV2NodeChanges(during.model, [{ type: 'position', id, position: { x: 42, y: 7 }, dragging: false }, { type: 'select', id }]);
    expect(end.settled).toBe(true);
    expect((parse(saveV2Canvas(end.model).layoutYaml) as { nodes: unknown }).nodes).toEqual({ [id]: { x: 42, y: 7 } });
    expect(saveV2Canvas(end.model).graphYaml).toBe(model.sourceYaml);
    expect(applyV2NodeChanges(model, [{ type: 'select', id }])).toEqual({ model, settled: false });
  });

  test('moving an unknown node or to a non-finite spot changes nothing', () => {
    const model = openWorkflowGraph(synthetic(1))!;
    expect(moveV2Node(model, 'ghost', { x: 1, y: 1 })).toBe(model);
    expect(moveV2Node(model, model.nodes[0]!.id, { x: Number.NaN, y: 1 })).toBe(model);
  });
});

describe('CANVAS-WF-TO-V2 · E1 — a v1 graph opens read-only with a «convert» hint, no silent rewrite', () => {
  const v1 = 'graph_id: legacy\nversion: 1\nentry_node: a\nterminal_nodes: [done]\nnodes:\n  - { node_id: a, kind: agent, recipe: "cmd:x", max_visits: 1 }\n  - { node_id: b, kind: gate, max_visits: 1 }\nedges:\n  - { from: a, on: outcome, map: { ok: b } }\n';
  test('model: read-only · hint · drawn · move refused · save refused', () => {
    expect(workflowGraphForm(parse(v1))).toBe('v1');
    const model = openWorkflowGraph(v1)!;
    expect(model.form).toBe('v1');
    expect(model.readOnly).toBe(true);
    expect(model.hint).toBe(V1_CONVERT_HINT);
    expect(model.hint).toContain('변환');
    expect(v2GraphLayout(model).nodes.map((node) => node.id)).toEqual(['a', 'b']);
    expect(moveV2Node(model, 'a', { x: 9, y: 9 })).toBe(model);
    expect(() => saveV2Canvas(model)).toThrow('변환');
    expect(model.sourceYaml).toBe(v1);
  });
  test('a wf DAG workflow is neither and keeps the existing editor path', () => {
    expect(workflowGraphForm(parse('name: demo\nnodes:\n  - { id: a, bash: echo }\n'))).toBe('workflow');
    expect(openWorkflowGraph('name: demo\nnodes:\n  - { id: a, bash: echo }\n')).toBeNull();
    expect(openWorkflowGraph('name: [unclosed\n')).toBeNull();
  });
  test('the editor draws the hint and no editing palette for v1; v2 shows the entry rail and no trigger card', () => {
    const v1Markup = renderToStaticMarkup(createElement(WorkflowGraph, { yaml: v1, editable: true, onChangeYaml: () => { throw new Error('v1 must not be rewritten'); } }));
    expect(v1Markup).toContain(V1_CONVERT_HINT);
    expect(v1Markup).not.toContain('+ Run a command');
    const v2Markup = renderToStaticMarkup(createElement(WorkflowGraph, { yaml: synthetic(0), editable: true, onChangeLayout: () => {} }));
    expect(v2Markup).toContain('Entry triggers');
    expect(v2Markup).toContain('*/15 * * * *');
    expect(v2Markup).not.toContain(V1_CONVERT_HINT);
    expect(v2Markup).not.toContain('+ Run a command'); // structure edits stay in YAML; the canvas moves nodes only
  });
});

describe('v2 card polish (label · type badge colour)', () => {
  test('cards carry the node label (id when absent) and the real type as badge; colour follows the type family', () => {
    const text = `apiVersion: elanous.dev/graph/v2
graph: { id: polish, version: 1.0.0, layer: flow, purpose: polish }
entry: read
nodes:
  - { id: read, type: extract, label: 링크 읽기 }
  - { id: think, type: prompt }
  - { id: ask, type: hitl, label: 승인 }
  - { id: run, type: code }
  - { id: odd, type: something-new }
edges:
  - { from: read, to: think }
  - { from: think, to: ask }
  - { from: ask, to: run }
  - { from: run, to: odd }
  - { from: odd, to: done }
terminal: [done, failed]
`;
    const layout = v2GraphLayout(openWorkflowGraph(text)!);
    const byId = Object.fromEntries(layout.nodes.map((n) => [n.id, n]));
    expect([byId.read!.label, byId.think!.label, byId.ask!.label]).toEqual(['링크 읽기', 'think', '승인']);
    expect(Object.values(byId).map((n) => [n.badge, n.variant])).toEqual([
      ['extract', 'extract'], ['prompt', 'prompt'], ['hitl', 'approval'], ['code', 'bash'], ['something-new', 'unknown'],
    ]);
    expect(v2Variant('gate')).toBe('if');
  });
});
