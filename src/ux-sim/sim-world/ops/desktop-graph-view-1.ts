import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const pwa = join(import.meta.dir, '../../../../apps/pwa');
const requirePwa = createRequire(join(pwa, 'package.json'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-GRAPH-VIEW-1',
  title: 'Show delivery progress and distinguish blocked graph nodes',
  async run(ctx) {
    const { createElement: h } = requirePwa('react');
    const { create, act } = requirePwa('react-test-renderer');
    const { renderToStaticMarkup } = requirePwa('react-dom/server');
    const { ReactFlow, ReactFlowProvider } = await import(Bun.resolveSync('@xyflow/react', pwa));
    const { QueryClient } = requirePwa('@tanstack/react-query');
    const { NexusProvider } = await import(join(pwa, 'src/nexus/hooks/use-nexus-context.tsx'));
    const { RunGraphView } = await import(join(pwa, 'src/components/workflows/RunGraphView.tsx'));

    const stages = ['implementation', 'review', 'judgment', 'landing'];
    const graph = {
      id: 'delivery', source: 'core', editable: false, entry_node: 'implementation', terminal_nodes: ['landing'],
      nodes: stages.map(node_id => ({ node_id, kind: 'agent', recipe: 'read-only', max_visits: 1 })),
      edges: stages.slice(1).map((to, i) => ({ from: stages[i], to })),
    };
    const fixture = join(ctx.universeRoot, 'delivery.json');
    const steps = stages.flatMap((node, i) => [
      { type: 'node-enter', node, visit: 1 },
      { type: 'node-exit', node, outcome: node === 'landing' ? 'blocked' : 'pass' },
      ...(i < 3 ? [{ type: 'edge-taken', from: node, to: stages[i + 1], via: 'default' }] : []),
    ]).map((step, i) => ({ ...step, seq: i + 1, ts: '2026-12-17T12:00:00Z' }));
    await Bun.write(fixture, JSON.stringify({ runId: 'delivery-1', graphId: graph.id, graphVersion: null, steps }));
    const queries = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
    queries.setQueryData(['run-graphs'], { graphs: [{ ...graph, nodeCount: 4 }] });
    queries.setQueryData(['run-graph', 'delivery'], graph);
    queries.setQueryData(['run-graph-flat', 'delivery'], graph);
    const client = { baseUrl: 'http://localhost', getRunGraphFlat: async () => graph };
    const globals = globalThis as Record<string, unknown>;
    const { window, IS_REACT_ACT_ENVIRONMENT } = globals;
    globals.window = { addEventListener() {}, removeEventListener() {} };
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    let view: ReturnType<typeof create>;
    try {
      const runs = [await Bun.file(fixture).json()];
      await act(async () => {
        view = create(h(NexusProvider, { client, queryClient: queries }, h(RunGraphView, { palette: [], runs })));
      });
      const { nodes, edges, nodeTypes } = view.root.findByType(ReactFlow).props;
      assert.deepEqual(edges.map((e: { source: string; target: string }) => [e.source, e.target]), [
        ['implementation', 'review'], ['review', 'judgment'], ['judgment', 'landing'],
      ]);
      // ReactFlow measures nodes in a browser. Render its registered node component with the actual canvas data.
      const badges = nodes.map((node: { id: string }) => {
        const html = renderToStaticMarkup(h(ReactFlowProvider, null, h(nodeTypes.run, node)));
        return [node.id, html.match(/data-testid="run-badge-[^"]+">([^<]+)/)?.[1]];
      });
      assert.deepEqual(badges, [
        ['implementation', '✓ done'], ['review', '✓ done'], ['judgment', '✓ done'], ['landing', '⛔ blocked'],
      ]);
      ctx.recorder.event('delivery.badges', { badges });
      return { ok: true };
    } finally {
      await act(async () => view?.unmount());
      queries.clear();
      globals.window = window;
      globals.IS_REACT_ACT_ENVIRONMENT = IS_REACT_ACT_ENVIRONMENT;
    }
  },
}];
