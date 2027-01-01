import { expect, test } from 'bun:test';
import { addNode, alignNodes, duplicateNode, emptyGraph, nudgeNodes, searchNodes } from './graph-canvas-model';
import { byTestId, canvasNodesOf, dispatchEditorKey, hasMinimap, mountEditor } from './weave-play-editor-harness';
import { text } from './weave-play-test-harness';

function make70NodeYaml(graphId = 'weave-70'): string {
  const nodes = Array.from({ length: 70 }, (_, i) => {
    const id = `node-${String(i + 1).padStart(2, '0')}`;
    const kind = i === 69 ? 'gate' : 'agent';
    return `  - { node_id: ${id}, kind: ${kind}, recipe: cmd:${id} }`;
  });
  const edges = Array.from({ length: 69 }, (_, i) => {
    const from = `node-${String(i + 1).padStart(2, '0')}`;
    const to = `node-${String(i + 2).padStart(2, '0')}`;
    return `  - { from: ${from}, to: ${to} }`;
  });
  return `graph_id: ${graphId}\nentry_node: node-01\nterminal_nodes: [node-70]\nnodes:\n${nodes.join('\n')}\nedges:\n${edges.join('\n')}\n`;
}

test('pure comfort helpers: search, align, nudge, and duplicate on 70 nodes', () => {
  let g = emptyGraph('comfort-70');
  for (let i = 1; i <= 70; i++) {
    g = addNode(g, { id: `n-${i}`, kind: i === 70 ? 'gate' : 'agent', x: i * 50, y: (i % 5) * 80 }).graph;
  }
  expect(g.nodes).toHaveLength(70);
  expect(searchNodes(g, '')).toEqual([]);
  expect(searchNodes(g, 'n-70').map((n) => n.id)).toEqual(['n-70']);
  expect(searchNodes(g, 'gate').map((n) => n.id)).toEqual(['n-70']);

  // Align requires at least 2 nodes; fewer than 2 is a no-op.
  expect(alignNodes(g, ['n-1'], 'left')).toBe(g);
  const alignedLeft = alignNodes(g, ['n-1', 'n-2', 'n-3'], 'left');
  expect(alignedLeft.nodes.slice(0, 3).map((n) => n.x)).toEqual([50, 50, 50]);

  const alignedTop = alignNodes(g, ['n-1', 'n-2', 'n-3'], 'top');
  expect(alignedTop.nodes.slice(0, 3).map((n) => n.y)).toEqual([80, 80, 80]);

  const nudged = nudgeNodes(alignedLeft, ['n-1', 'n-2'], 20, -10);
  expect(nudged.nodes[0]!.x).toBe(70);
  expect(nudged.nodes[0]!.y).toBe(70);

  const dup = duplicateNode(g, 'n-1');
  expect(dup.graph.nodes).toHaveLength(71);
  expect(dup.id).not.toBe('n-1');
});

function make70NodeDetail(graphId = 'weave-70') {
  const nodes = Array.from({ length: 70 }, (_, i) => {
    const node_id = `node-${String(i + 1).padStart(2, '0')}`;
    return { node_id, kind: i === 69 ? 'gate' : 'agent', recipe: `cmd:${node_id}`, max_visits: 1 };
  });
  const edges = Array.from({ length: 69 }, (_, i) => ({
    from: `node-${String(i + 1).padStart(2, '0')}`,
    to: `node-${String(i + 2).padStart(2, '0')}`,
  }));
  return { id: graphId, source: 'mine', editable: true, graph_hash: 'h', entry_node: 'node-01', terminal_nodes: ['node-70'], nodes, edges };
}

test('shipped editor path supports search, align, minimap, and keyboard shortcuts on a 70-node weave', async () => {
  const yaml = make70NodeYaml();
  const ed = await mountEditor(null, { graphId: 'weave-70', yaml, detail: make70NodeDetail() });
  try {
    expect(canvasNodesOf(ed.root)).toHaveLength(70);

    // 1. Minimap is rendered for 70 nodes and can be toggled.
    expect(hasMinimap(ed.root)).toBe(true);
    await ed.click(byTestId(ed.root, 'canvas-minimap-toggle'));
    expect(hasMinimap(ed.root)).toBe(false);
    await ed.click(byTestId(ed.root, 'canvas-minimap-toggle'));
    expect(hasMinimap(ed.root)).toBe(true);

    // 2. Search matches nodes, dims non-matches, and steps through results.
    await ed.change(byTestId(ed.root, 'canvas-search-input'), 'node-1');
    expect(text(byTestId(ed.root, 'canvas-search-count'))).toBe('1/10');
    const c1 = canvasNodesOf(ed.root).find((c) => c.id === 'node-01')!;
    const c10 = canvasNodesOf(ed.root).find((c) => c.id === 'node-10')!;
    expect(c1.style?.opacity).toBeLessThan(1);
    expect(c10.style?.opacity).toBeUndefined();
    expect(c10.selected).toBe(true);

    await ed.click(ed.root.findByProps({ 'aria-label': 'Next match' }));
    expect(text(byTestId(ed.root, 'canvas-search-count'))).toBe('2/10');
    expect(canvasNodesOf(ed.root).find((c) => c.id === 'node-11')!.selected).toBe(true);

    await ed.click(ed.root.findByProps({ 'aria-label': 'Clear search' }));
    expect(ed.root.findAllByProps({ 'data-testid': 'canvas-search-count' })).toHaveLength(0);

    // 3. Keyboard shortcuts: Cmd+A selects all 70, ArrowRight nudges, Cmd+D duplicates, Delete removes, INPUT is not hijacked.
    expect(await dispatchEditorKey('a', { metaKey: true, targetTag: 'INPUT' })).toBe(false);
    expect(await dispatchEditorKey('a', { metaKey: true })).toBe(true);
    expect(canvasNodesOf(ed.root).filter((c) => c.selected)).toHaveLength(70);

    const beforeX = canvasNodesOf(ed.root).find((c) => c.id === 'node-01')!.position.x;
    expect(await dispatchEditorKey('ArrowRight')).toBe(true);
    expect(canvasNodesOf(ed.root).find((c) => c.id === 'node-01')!.position.x).toBe(beforeX + 20);

    // 4. Align: align-left aligns all 70 selected nodes to the same x; auto-align restores layered layout.
    await ed.click(byTestId(ed.root, 'canvas-align-left'));
    expect(new Set(canvasNodesOf(ed.root).map((c) => c.position.x)).size).toBe(1);

    await ed.click(byTestId(ed.root, 'canvas-auto-align'));
    expect(new Set(canvasNodesOf(ed.root).map((c) => c.position.x)).size).toBeGreaterThan(1);

    // Duplicate + Delete via shortcuts on a single selected node.
    await ed.change(byTestId(ed.root, 'canvas-search-input'), 'node-70');
    await ed.click(ed.root.findByProps({ 'aria-label': 'Clear search' }));
    expect(await dispatchEditorKey('d', { metaKey: true })).toBe(true);
    expect(canvasNodesOf(ed.root)).toHaveLength(71);
    expect(await dispatchEditorKey('Delete')).toBe(true);
    expect(canvasNodesOf(ed.root)).toHaveLength(70);
  } finally {
    await ed.unmount();
  }
});
