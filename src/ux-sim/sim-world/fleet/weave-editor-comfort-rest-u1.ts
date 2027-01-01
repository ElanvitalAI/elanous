// WEAVE-EDITOR-COMFORT-REST-U1 — Search, align, minimap and shortcuts work on a 70-node weave
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleGraphsGet } from '../../../nexus/api/graphs-api.js';
import type { SimWorldScenario } from '../types.js';

const graphId = 'weave-70';

interface CanvasNodeView {
  id: string;
  type?: string;
  position: { x: number; y: number };
  selected?: boolean;
  style?: { opacity?: number };
}
interface ComfortEditor {
  readonly root: unknown;
  click(node: unknown): Promise<void>;
  change(node: unknown, value: string): Promise<void>;
  unmount(): Promise<void>;
}

function make70NodeYaml(): string {
  const nodes = Array.from({ length: 70 }, (_, i) => {
    const id = `node-${String(i + 1).padStart(2, '0')}`;
    const kind = i === 69 ? 'gate' : 'agent';
    return `  - { node_id: ${id}, kind: ${kind}, recipe: none, max_visits: 1 }`;
  });
  const edges = Array.from({ length: 69 }, (_, i) => {
    const from = `node-${String(i + 1).padStart(2, '0')}`;
    const to = `node-${String(i + 2).padStart(2, '0')}`;
    return `  - { from: ${from}, to: ${to} }`;
  });
  return `graph_id: ${graphId}\nversion: 1\nentry_node: node-01\nterminal_nodes: [node-70]\nnodes:\n${nodes.join('\n')}\nedges:\n${edges.join('\n')}\n`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-EDITOR-COMFORT-REST-U1',
    title: 'Search, align, minimap and shortcuts work on a 70-node weave',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'weave-editor-comfort');
      const mineDir = join(root, 'graph-catalog');
      mkdirSync(mineDir, { recursive: true });
      const yaml = make70NodeYaml();
      writeFileSync(join(mineDir, `${graphId}.yaml`), yaml);

      const graphs = (pathname: string) => handleGraphsGet(pathname, undefined, { mineDir });
      for (const path of ['/v1/graphs', `/v1/graphs/${graphId}`, `/v1/graphs/${graphId}/yaml`]) {
        assert.equal(graphs(path).status, 200, `real graph API: ${path}`);
      }

      const editor = '../../../../apps/pwa/src/components/editor/';
      const { byTestId, canvasNodesOf, dispatchEditorKey, hasMinimap, mountEditor } = await import(new URL(`${editor}weave-play-editor-harness.tsx`, import.meta.url).href);
      const { text } = await import(new URL(`${editor}weave-play-test-harness.tsx`, import.meta.url).href);

      const ed: ComfortEditor = await mountEditor(null, { graphId, yaml, detail: null, graphs });
      const record = (check: string) => ctx.recorder.event('graph.weave-editor-comfort', { check, seed: ctx.seed });

      try {
        const cards = (): CanvasNodeView[] => canvasNodesOf(ed.root);
        assert.equal(cards().length, 70, 'expected 70-node weave on shipped editor path');

        // 1. Minimap is rendered for 70 nodes and toggles cleanly.
        assert.equal(hasMinimap(ed.root), true, 'minimap must render for 70-node weave');
        await ed.click(byTestId(ed.root, 'canvas-minimap-toggle'));
        assert.equal(hasMinimap(ed.root), false, 'minimap toggle hides minimap');
        await ed.click(byTestId(ed.root, 'canvas-minimap-toggle'));
        assert.equal(hasMinimap(ed.root), true, 'minimap toggle restores minimap');
        record('minimap-70-nodes');

        // 2. Search finds matching nodes, dims non-matches, and steps through results.
        await ed.change(byTestId(ed.root, 'canvas-search-input'), 'node-1');
        assert.equal(text(byTestId(ed.root, 'canvas-search-count')), '1/10');
        assert.equal(cards().find((c) => c.id === 'node-10')?.selected, true);
        assert.ok((cards().find((c) => c.id === 'node-01')?.style?.opacity ?? 1) < 1, 'non-matching node should dim');
        await ed.click((ed.root as { findByProps(p: Record<string, unknown>): unknown }).findByProps({ 'aria-label': 'Next match' }));
        assert.equal(text(byTestId(ed.root, 'canvas-search-count')), '2/10');
        assert.equal(cards().find((c) => c.id === 'node-11')?.selected, true);
        await ed.click((ed.root as { findByProps(p: Record<string, unknown>): unknown }).findByProps({ 'aria-label': 'Clear search' }));
        record('search-70-nodes');

        // 3. Keyboard shortcuts work on the 70-node weave (Cmd+A, ArrowRight, Cmd+D, Delete).
        assert.equal(await dispatchEditorKey('a', { metaKey: true, targetTag: 'INPUT' }), false, 'input typing must not be hijacked');
        assert.equal(await dispatchEditorKey('a', { metaKey: true }), true, 'Cmd+A selects all nodes');
        assert.equal(cards().filter((c) => c.selected).length, 70);
        const beforeX = cards().find((c) => c.id === 'node-01')!.position.x;
        assert.equal(await dispatchEditorKey('ArrowRight'), true, 'ArrowRight nudges selected nodes');
        assert.equal(cards().find((c) => c.id === 'node-01')!.position.x, beforeX + 20);
        record('shortcuts-70-nodes');

        // 4. Align works on selected nodes and Auto-align re-layouts all 70 nodes.
        await ed.click(byTestId(ed.root, 'canvas-align-left'));
        assert.equal(new Set(cards().map((c) => c.position.x)).size, 1, 'align-left aligns all selected nodes to one x');
        await ed.click(byTestId(ed.root, 'canvas-auto-align'));
        assert.ok(new Set(cards().map((c) => c.position.x)).size > 1, 'auto-align restores layered layout');
        record('align-70-nodes');

        // Duplicate + Delete via shortcuts on a single selected node.
        await ed.change(byTestId(ed.root, 'canvas-search-input'), 'node-70');
        await ed.click((ed.root as { findByProps(p: Record<string, unknown>): unknown }).findByProps({ 'aria-label': 'Clear search' }));
        assert.equal(await dispatchEditorKey('d', { metaKey: true }), true, 'Cmd+D duplicates selected node');
        assert.equal(cards().length, 71);
        assert.equal(await dispatchEditorKey('Delete'), true, 'Delete removes selected node');
        assert.equal(cards().length, 70);

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 0, costUsd: 0 });
        return { ok: true };
      } finally {
        await ed.unmount();
      }
    },
  },
];
