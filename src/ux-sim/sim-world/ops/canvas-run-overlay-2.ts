import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { elanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

const pwaRoot = join(import.meta.dir, '../../../../apps/pwa');
const requirePwa = createRequire(join(pwaRoot, 'package.json'));
const at = '2026-12-12T00:00:00.000Z';
const graph = {
  id: 'replay-graph', source: 'core', editable: false, graph_hash: 'same-version',
  entry_node: 'organ', terminal_nodes: ['review'],
  nodes: ['organ', 'review', 'failed', 'plain'].map(node_id => ({ node_id, kind: 'agent', recipe: 'read-only', max_visits: 3 })),
  edges: [{ from: 'organ', to: 'review' }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-RUN-OVERLAY-2',
  title: 'Replay past runs and open organ nodes on the canvas',
  async run(ctx) {
    const { createElement } = requirePwa('react');
    const { create, act } = requirePwa('react-test-renderer');
    const { QueryClient } = requirePwa('@tanstack/react-query');
    const { NexusProvider } = await import(join(pwaRoot, 'src/nexus/hooks/use-nexus-context.tsx'));
    const { RunGraphView } = await import(join(pwaRoot, 'src/components/workflows/RunGraphView.tsx'));

    const steps = [
      { type: 'node-enter', node: 'organ', visit: 1 },
      { type: 'node-exit', node: 'organ', outcome: 'rework' },
      { type: 'node-enter', node: 'organ', visit: 2 },
      { type: 'node-exit', node: 'organ', outcome: 'pass' },
      { type: 'edge-taken', from: 'organ', to: 'review', via: 'default' },
      { type: 'node-exit', node: 'failed', outcome: 'fail' },
      { type: 'node-enter', node: 'review', visit: 1 },
    ].map((step, index) => ({ ...step, seq: index + 1, ts: at }));
    const fixture = join(ctx.universeRoot, 'canvas-run-feed.json');
    await Bun.write(fixture, JSON.stringify({
      runId: 'past', graphId: graph.id, status: 'awaiting-approval', graphVersion: 'same-version',
      steps, maps: { organ: { done: 2, total: 5 } }, organRefs: { organ: { organ: 'archive-organ', gen: 2 } },
    }));
    const calls: string[] = [];
    const client = {
      baseUrl: 'http://localhost',
      getRunGraphs: async () => ({ graphs: [{ ...graph, nodeCount: 4 }] }),
      getRunGraph: async () => graph,
      getRunGraphFlat: async () => graph,
      getGraphRunFeed: async () => ({ runs: ['latest', 'past', 'unavailable-version'].map(runId => ({ runId })) }),
      getGraphRunFeedRun: async (id: string, runId: string) => {
        assert.equal(id, 'replay-graph');
        calls.push(runId);
        const past = await Bun.file(fixture).json();
        if (runId === 'latest') return { ledger: { ...past, runId, steps: [], maps: {}, organRefs: {} } };
        if (runId === 'unavailable-version') return { ledger: { ...past, runId, graphVersion: 'missing-version' } };
        return { ledger: past };
      },
      getStagePolicy: async () => ({ policy: elanStagePolicy(workCanvasPolicy()) }),
      getOrganEvents: async (organ: string) => {
        assert.equal(organ, 'archive-organ');
        return { events: [
          { type: 'organ.formed', title: 'Archived organ', depts: {}, nodes: [] },
          { type: 'member.joined', member: { id: 'archive-captain', name: 'Archive Captain', role: 'captain' } },
          { type: 'organ.dissolved' },
          { type: 'organ.formed', title: 'Later generation', gen: 3 },
        ].map((line, index) => ({ v: 1, seq: index + 1, at, organ, gen: 2, ...line })) };
      },
    };
    const globals = globalThis as Record<string, unknown>;
    const previous = { window: globals.window, act: globals.IS_REACT_ACT_ENVIRONMENT };
    const noop = () => {};
    globals.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: true, addEventListener: noop, removeEventListener: noop }) };
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let view: ReturnType<typeof create>;
    try {
      await act(async () => { view = create(createElement(NexusProvider, { client, queryClient: queries }, createElement(RunGraphView, { palette: [] }))); });
      const flow = () => view.root.findAll((element: { props: Record<string, unknown> }) =>
        Array.isArray(element.props.nodes) && element.props.nodesDraggable === false)[0];
      const stepsSlider = () => view.root.findByProps({ 'aria-label': '걸음 되감기' });
      const stage = () => view.root.findAllByProps({ 'data-elanous-elan-stage': 'archive-organ' });
      const settle = async (ready: () => boolean) => {
        for (let attempt = 0; attempt < 30; attempt++) {
          await act(async () => { await Bun.sleep(10); });
          try { if (ready()) return; } catch { /* the query has not rendered yet */ }
        }
        assert.fail('Canvas query did not render');
      };
      const node = (id: string) => flow().props.nodes.find((item: { id: string }) => item.id === id);
      const pickRun = (value: string) => act(async () => view.root.findByProps({ 'aria-label': '지난 런 되감기' }).props.onChange({ target: { value } }));
      const clickNode = (id: string) => act(async () => flow().props.onNodeClick?.({}, node(id)));
      await settle(() => calls.includes('latest') && !!node('organ'));
      const canvas = flow();
      assert.equal(node('organ').data.run, undefined);
      await pickRun('1');
      await settle(() => node('organ').data.run?.state === 'done');
      assert.equal(flow(), canvas);
      assert.equal(calls.at(-1), 'past');
      assert.equal(node('organ').data.run.retries, 1);
      assert.deepEqual(node('organ').data.run.map, { done: 2, total: 5 });
      assert.equal(node('review').data.run.state, 'needs-human');
      assert.equal(node('failed').data.run.state, 'failed');
      assert.equal(node('plain').data.run, undefined);
      assert.equal(flow().props.edges[0].data.runExit, 'pass');

      await act(async () => stepsSlider().props.onChange({ target: { value: '0' } }));
      assert.equal(node('organ').data.run.state, 'running');
      assert.equal(flow().props.edges[0].data?.runExit, undefined);
      await act(async () => stepsSlider().props.onChange({ target: { value: '1' } }));
      assert.equal(node('organ').data.run.state, 'rework');
      await act(async () => stepsSlider().props.onChange({ target: { value: '6' } }));

      await clickNode('plain');
      assert.equal(stage().length, 0);
      await clickNode('organ');
      assert.equal(stage().length, 1);
      assert.equal(stage()[0].props['data-phase'], 'dissolved');
      assert.equal(view.root.findAllByProps({ 'data-elanous-stage-tile': 'archive-captain' }).length, 1);
      const header = stage()[0].findAllByType('span').find((span: { children: unknown[] }) => span.children[0] === 'Archived organ');
      assert.equal(header?.children.join(''), 'Archived organ · g2 · 1 Elans');
      await act(async () => view.root.findAllByType('button').find((button: { children: unknown[] }) => button.children.includes('Back to canvas')).props.onClick());
      assert.equal(stage().length, 0);
      assert.equal(flow(), canvas);
      assert.equal(node('organ').data.run.state, 'done');

      await pickRun('2');
      await settle(() => view.root.findAllByProps({ 'data-testid': 'run-overlay-newer-draft' }).length === 1);
      assert.equal(node('organ').data.run, undefined);
      await clickNode('organ');
      assert.equal(stage().length, 0);
      ctx.recorder.event('canvas.replay', { run: 'past', organ: 'archive-organ', generation: 2, unavailableVersion: 'no overlay' });
      return { ok: true };
    } finally {
      await act(async () => view?.unmount());
      queries.clear();
      globals.window = previous.window;
      globals.IS_REACT_ACT_ENVIRONMENT = previous.act;
    }
  },
}];
